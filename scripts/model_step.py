"""Build a part modelled with build123d and write it as a print STEP file.

Not run by hand: `node scripts/model-step.mjs <part>.model.py` runs this in
the CAD tools' own Python (it installs them the first time) and passes the
model and where the STEP goes. What a model is, is said in the header of
scripts/model-step.mjs and in guides/geometry.md.

A model is a Python file that ends by naming what it made:

    bodies = {"nest": nest.part}                          # one body
    bodies = {"nest": (nest.part, (0.2, 0.6, 0.3)),       # with a colour, r g b in 0..1
              "pin": pin.part}                            # several bodies

A value may be a build123d shape, a builder (BuildPart: its `.part` is
taken) or a (shape, colour) pair. Millimetres, z up.

For every body this prints its size, where it lies and its volume — the
same line the mesh pipeline's --list gives — and refuses an empty one: a
cut that removed everything must not become a STEP of nothing.
"""
import os
import runpy
import sys
import traceback


def fail(msg):
    print(msg, file=sys.stderr)
    sys.exit(1)


def main():
    if len(sys.argv) != 3:
        fail("usage: model_step.py <part.model.py> <out.step>   (run it through scripts/model-step.mjs)")
    model, out = sys.argv[1], sys.argv[2]
    try:
        from build123d import Color, Compound, Shape, export_step
    except Exception as e:  # the tools are not there: model-step.mjs installs them
        fail(f"{model}: build123d could not be loaded ({e}) — run the model through scripts/model-step.mjs, which installs it")

    # ---- run the model ----
    here = os.path.abspath(model)
    try:
        made = runpy.run_path(here, run_name="__model__")
    except SystemExit:
        raise
    except BaseException as e:
        # where in the MODEL it went wrong, not where inside the CAD library
        lines = [f"line {f.lineno}: {f.line}" for f in traceback.extract_tb(e.__traceback__) if os.path.abspath(f.filename) == here]
        at = f" ({lines[-1]})" if lines else ""
        fail(f"{model}: the model raised while building: {type(e).__name__}: {e}{at} — a fillet larger than its edge, "
             f"a sketch that is not closed, a boolean on nothing, or a name that build123d does not have")

    bodies = made.get("bodies")
    if bodies is None:
        fail(f'{model}: end the model with what it made:  bodies = {{"<name>": <part>}}   (a build123d shape, or a BuildPart)')
    if isinstance(bodies, Shape) or hasattr(bodies, "part"):
        bodies = {os.path.basename(model).split(".")[0]: bodies}
    if isinstance(bodies, (list, tuple)):
        bodies = {f"body{i + 1}": b for i, b in enumerate(bodies)}
    if not isinstance(bodies, dict) or not bodies:
        fail(f'{model}: `bodies` must be a dict of name -> part, e.g. {{"nest": nest.part}}')

    # ---- check each body, and say what it is ----
    shapes = []
    for name, value in bodies.items():
        if not isinstance(name, str) or not name:
            fail(f"{model}: a body's name must be text (it is what step-to-mesh.mjs picks the body by), not {name!r}")
        color = (0.8, 0.8, 0.8)
        if isinstance(value, (list, tuple)) and len(value) == 2:
            value, color = value
        shape = getattr(value, "part", value)       # a BuildPart builder: what it built
        if shape is None:
            fail(f"{model}: body '{name}' is empty — its builder made nothing")
        if not isinstance(shape, Shape):
            fail(f"{model}: body '{name}' is a {type(shape).__name__}, not a 3D shape (did a sketch miss its extrude?)")
        try:
            volume = shape.volume
            box = shape.bounding_box()
        except Exception as e:
            fail(f"{model}: measuring body '{name}' failed in the CAD kernel ({e}) — an empty or invalid shape")
        if not volume > 1e-9:
            fail(f"{model}: body '{name}' is empty (volume {volume}) — a cut removed everything, or the shape is not a solid")
        try:
            rgb = tuple(float(c) for c in color)[:3]
            if len(rgb) != 3 or not all(0 <= c <= 1 for c in rgb):
                raise ValueError
        except Exception:
            fail(f"{model}: the colour of body '{name}' must be (r, g, b), each 0..1 — not {color!r}")
        lo, hi = (box.min.X, box.min.Y, box.min.Z), (box.max.X, box.max.Y, box.max.Z)
        f = lambda v: f"{v:.3f}"
        print(f"{name}: {' x '.join(f(h - l) for l, h in zip(lo, hi))} mm, x {f(lo[0])}..{f(hi[0])}  y {f(lo[1])}..{f(hi[1])}  "
              f"z {f(lo[2])}..{f(hi[2])}, volume {volume:.1f} mm3")
        # a body made of several separate solids (nine pins, four screws): each solid carries the body's
        # colour itself — a colour on the group alone does not reach them in the STEP, and they come out grey
        solids = shape.solids()
        if len(solids) > 1:
            for piece in solids:
                piece.label = name
                piece.color = Color(*rgb)
            shape = Compound(children=list(solids))
        shape.label = name
        shape.color = Color(*rgb)
        shapes.append(shape)

    # ---- the STEP: every body under its own name and colour ----
    try:
        whole = shapes[0] if len(shapes) == 1 else Compound(children=shapes, label=os.path.basename(out).split(".")[0])
        export_step(whole, out)
    except Exception as e:
        fail(f"{model}: writing the STEP failed in the CAD kernel ({e})")
    print(f"wrote {out}")

    # ---- the part's CONVEX PIECES, when the model names them ----
    # `collision = [solid, …]` (or a dict of name -> solid): the convex solids the
    # part is made of, for the physics — a wall, a floor, a pin, each on its
    # own, with the pockets left open between them. Written beside the STEP as
    # <part>.pieces.json: the points of each piece, in METRES, the model's frame.
    pieces = made.get("collision")
    if pieces is not None:
        import json
        if isinstance(pieces, dict):
            pieces = list(pieces.values())
        out_pieces, total = [], 0.0
        for i, value in enumerate(pieces):
            shape = getattr(value, "part", value)
            if not isinstance(shape, Shape):
                fail(f"{model}: collision piece {i + 1} is a {type(shape).__name__}, not a 3D shape")
            try:
                verts, _ = shape.tessellate(0.02, 0.4)          # a round piece as some sixteen sides: a hull needs no more
                volume = shape.volume
            except Exception as e:
                fail(f"{model}: collision piece {i + 1} could not be meshed ({e})")
            pts = sorted({(round(v.X / 1000, 6), round(v.Y / 1000, 6), round(v.Z / 1000, 6)) for v in verts})
            if len(pts) < 4 or not volume > 1e-9:
                fail(f"{model}: collision piece {i + 1} is empty or flat")
            out_pieces.append([list(p) for p in pts])
            total += volume
        where = out[:-5] + ".pieces.json" if out.endswith(".step") else out + ".pieces.json"
        with open(where, "w", encoding="utf-8") as f:
            json.dump({"about": "the part's convex pieces for the physics: the points of each, metres, in the part's frame "
                                "(scripts/model-step.mjs, from `collision` in the model)", "pieces": out_pieces}, f, separators=(",", ":"))
        print(f"collision: {len(out_pieces)} convex pieces, {total:.1f} mm3 in all -> {where}")


if __name__ == "__main__":
    main()
