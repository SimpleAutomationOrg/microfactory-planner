# back_case.model.py — the back shell of the same generic enclosure
# (front_case.model.py). Millimetres, the assembled device's frame: this
# shell fills z 1.0 .. 5.7, its outer face at z 1.0, its rim at z 5.7.
#
#  - the same outline, 47.8 x 74.1, corners rounded 4 mm;
#  - a plain outer face (a suction cup sits anywhere on it), its edge rounded;
#  - four counterbored holes for the M2 screws, over the front shell's bosses;
#  - two ribs across the inside that stiffen the face and press on the board.
from build123d import *

W, L = 47.8, 74.1
Z0, Z1 = 1.0, 5.7           # the outer face, the rim
WALL, FACE = 1.6, 1.4
BOSS = (19.4, 32.5)

with BuildPart() as case:
    with BuildSketch(Plane.XY.offset(Z0)):
        RectangleRounded(W, L, 4)
    extrude(amount=Z1 - Z0)
    fillet(case.edges().group_by(Axis.Z)[0], radius=0.8)
    with BuildSketch(Plane.XY.offset(Z1)):                       # the cavity
        RectangleRounded(W - 2 * WALL, L - 2 * WALL, 4 - WALL)
    extrude(amount=-(Z1 - Z0 - FACE), mode=Mode.SUBTRACT)
    with BuildSketch(Plane.XY.offset(Z0 + FACE)):                # pads round the screw holes
        with Locations(*[(x, y) for x in (-BOSS[0], BOSS[0]) for y in (-BOSS[1], BOSS[1])]):
            Circle(2.3)
    extrude(amount=Z1 - Z0 - FACE)
    with BuildSketch(Plane.XY.offset(Z0 + FACE)):                # the ribs
        with Locations((0, -12), (0, 12)):
            Rectangle(W - 2 * WALL, 1.2)
    extrude(amount=1.6)
    with Locations(*[(x, y, Z0) for x in (-BOSS[0], BOSS[0]) for y in (-BOSS[1], BOSS[1])]):
        Cylinder(1.1, Z1 - Z0, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)   # M2 clearance
        Cylinder(2.0, 2.2, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)       # the head, sunk in

bodies = {"back_case": (case.part, (0.80, 0.81, 0.83))}
