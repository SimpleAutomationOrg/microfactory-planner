"""Measure a STEP file from its exact geometry (build123d / Open CASCADE).

Not run by hand: `node scripts/inspect-step.mjs <file.step> [--fit <other.step>]`
runs this in the CAD tools' own Python. What it prints is said there.
"""
import math
import sys


def fail(msg):
    print(msg, file=sys.stderr)
    sys.exit(1)


def fmt(v, d=3):
    return f"{0.0 if abs(v) < 0.5 * 10 ** -d else v:.{d}f}"


def fmt3(p, d=3):
    return ", ".join(fmt(v, d) for v in p)


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def add(a, b, s=1.0):
    return (a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s)


def features(solid):
    """The faces that matter when something has to mate with a part:
    cylinders — bores and bosses: diameter, axis line, where along it, and
                whether it is a full circle (a hole) or an arc (a fillet);
    planes    — flat faces by outward normal and offset along it, with area.
    Faces of one bore that the CAD split in halves are joined."""
    from build123d import GeomType, Vector
    from OCP.BRepAdaptor import BRepAdaptor_Surface

    key = lambda *v: " ".join(fmt(x, 2) for x in v)
    cyl, planes = {}, {}
    for f in solid.faces():
        if f.geom_type == GeomType.CYLINDER:
            s = BRepAdaptor_Surface(f.wrapped)
            c = s.Cylinder()
            radius, loc, d = c.Radius(), c.Location(), c.Axis().Direction()
            if not radius > 1e-6:
                continue
            origin, axis = (loc.X(), loc.Y(), loc.Z()), (d.X(), d.Y(), d.Z())
            u0, u1, v0, v1 = s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()
            # a point on the face, and whether its material lies inside the cylinder (a boss) or outside it (a bore)
            p = s.Value((u0 + u1) / 2, (v0 + v1) / 2)
            p = (p.X(), p.Y(), p.Z())
            radial = add(p, add(origin, axis, dot(add(p, origin, -1), axis)), -1)
            n = f.normal_at(Vector(*p))
            boss = dot((n.X, n.Y, n.Z), radial) > 0
            # along the axis, measured from the origin's foot on it — and one sign for the axis, so both halves of a bore agree
            base = dot(origin, axis)
            along = sorted((base + v0, base + v1))
            lead = next((x for x in axis if abs(x) > 1e-6), 1.0)
            if lead < 0:
                axis, along = tuple(-x for x in axis), sorted((-along[0], -along[1]))
            foot = add(origin, axis, -dot(origin, axis))          # the axis line's point nearest the origin
            k = key(radius, *axis, *foot, 1 if boss else 0)
            e = cyl.setdefault(k, {"diameter": 2 * radius, "axis": axis, "foot": foot, "boss": boss, "arc": 0.0, "from": math.inf, "to": -math.inf})
            e["arc"] += u1 - u0
            e["from"], e["to"] = min(e["from"], along[0]), max(e["to"], along[1])
        elif f.geom_type == GeomType.PLANE:
            c = f.center()
            n = f.normal_at(c)
            n, c = (n.X, n.Y, n.Z), (c.X, c.Y, c.Z)
            k = key(*n, dot(n, c))
            e = planes.setdefault(k, {"normal": n, "offset": dot(n, c), "area": 0.0})
            e["area"] += f.area
    cylinders = []
    for e in cyl.values():
        e["full"] = e["arc"] > 2 * math.pi - 1e-3
        e["ends"] = (add(e["foot"], e["axis"], e["from"]), add(e["foot"], e["axis"], e["to"]))
        e["length"] = e["to"] - e["from"]
        cylinders.append(e)
    cylinders.sort(key=lambda c: (not c["full"], c["boss"], c["diameter"], c["from"]))
    return cylinders, sorted(planes.values(), key=lambda p: -p["area"])


def main():
    args = sys.argv[1:]
    other = None
    if "--fit" in args:
        i = args.index("--fit")
        if i + 1 >= len(args):
            fail("usage: inspect-step.mjs <file.step> [--fit <other.step>]")
        other = args[i + 1]
        del args[i:i + 2]
    if len(args) != 1:
        fail("usage: inspect-step.mjs <file.step> [--fit <other.step>]")
    path = args[0]
    from build123d import CenterOf, import_step

    def load(p):
        try:
            return import_step(p)
        except Exception as e:
            fail(f"could not read {p}: {e}")

    shape = load(path)
    bodies = list(shape.solids()) or [shape]
    print(f"{path}: {len(bodies)} bod{'y' if len(bodies) == 1 else 'ies'}  (mm, the file's own frame)")
    for i, b in enumerate(bodies):
        box = b.bounding_box()
        lo, hi = (box.min.X, box.min.Y, box.min.Z), (box.max.X, box.max.Y, box.max.Z)
        c = b.center(CenterOf.MASS)
        print(f"\nbody {i + 1}: {fmt3([h - l for l, h in zip(lo, hi)])} mm   x {fmt(lo[0])}..{fmt(hi[0])}  y {fmt(lo[1])}..{fmt(hi[1])}  z {fmt(lo[2])}..{fmt(hi[2])}")
        print(f"  volume {fmt(b.volume, 1)} mm3, centre of mass ({fmt3((c.X, c.Y, c.Z))})")
        cylinders, planes = features(b)
        round_ = [c for c in cylinders if c["full"]]
        arcs = len(cylinders) - len(round_)
        for c in round_[:40]:
            print(f"  {'boss' if c['boss'] else 'bore'} dia {fmt(c['diameter'])}  axis ({fmt3(c['axis'], 2)})  from ({fmt3(c['ends'][0])}) to ({fmt3(c['ends'][1])})  length {fmt(c['length'])}")
        if len(round_) > 40:
            print(f"  ... and {len(round_) - 40} more bores/bosses")
        if arcs:
            print(f"  {arcs} cylindrical arc{'s' if arcs > 1 else ''} (fillets, rounded corners) not listed")
        for p in planes[:8]:
            print(f"  flat face  normal ({fmt3(p['normal'], 2)})  at {fmt(p['offset'])} along it  area {fmt(p['area'], 1)} mm2")
        if len(planes) > 8:
            print(f"  ... and {len(planes) - 8} smaller flat faces")

    if other:
        b = load(other)
        # how the two sit together: the material they share, or the smallest gap between them
        overlap = 0.0
        try:
            for x in shape.solids():
                for y in b.solids():
                    common = x.intersect(y)
                    if common is not None:
                        overlap += sum(s.volume for s in (common if isinstance(common, (list, tuple)) else [common]))
        except Exception:
            overlap = 0.0
        if not overlap > 1e-6:
            overlap = 0.0
        print(f"\nfit with {other}, both as placed in their frames:")
        if overlap:
            print(f"  THEY INTERFERE: {fmt(overlap, 2)} mm3 of shared material")
        else:
            gap = shape.distance_to(b)
            print("  they touch (gap 0.000 mm) and share no material" if gap < 1e-6 else f"  clear: the smallest gap between them is {fmt(gap)} mm")


if __name__ == "__main__":
    main()
