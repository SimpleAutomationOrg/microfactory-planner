# front_case.model.py — the front shell of a small handheld device: a generic
# two-shell enclosure drawn for this demo. Millimetres. The frame is the
# assembled device's: this shell fills z 5.2 .. 11.0, its outer face at
# z 11.0, its open side (the rim the back shell meets) at z 5.2.
#
#  - outline 47.8 x 74.1, corners rounded 4 mm, the outer face's edge rounded;
#  - a display window toward +y and a round hole for the button toward -y;
#    the middle is left solid, so a suction cup has a face to sit on;
#  - four bosses in the corners for the M2 screws that close the device.
from build123d import *

W, L = 47.8, 74.1
Z0, Z1 = 5.2, 11.0          # the rim, the outer face
WALL, FACE = 1.6, 1.6
BOSS = (19.4, 32.5)         # the screw bosses, either side of the middle

with BuildPart() as case:
    with BuildSketch(Plane.XY.offset(Z0)):
        RectangleRounded(W, L, 4)
    extrude(amount=Z1 - Z0)
    fillet(case.edges().group_by(Axis.Z)[-1], radius=0.8)
    with BuildSketch(Plane.XY.offset(Z0)):                       # the cavity
        RectangleRounded(W - 2 * WALL, L - 2 * WALL, 4 - WALL)
    extrude(amount=Z1 - Z0 - FACE, mode=Mode.SUBTRACT)
    with BuildSketch(Plane.XY.offset(Z0)):                       # the bosses
        with Locations(*[(x, y) for x in (-BOSS[0], BOSS[0]) for y in (-BOSS[1], BOSS[1])]):
            Circle(2.3)
            Circle(0.8, mode=Mode.SUBTRACT)
    extrude(amount=Z1 - Z0 - FACE)
    with BuildSketch(Plane.XY.offset(Z1)):                       # the display window
        with Locations((0, 20)):
            RectangleRounded(31, 21, 1.5)
    extrude(amount=-FACE, mode=Mode.SUBTRACT)
    with BuildSketch(Plane.XY.offset(Z1 - FACE)):                # the ledge the display glass lies on
        with Locations((0, 20)):
            RectangleRounded(34, 24, 1.5)
            RectangleRounded(31, 21, 1.5, mode=Mode.SUBTRACT)
    extrude(amount=-0.8)
    with Locations((0, -24, Z1)):                                # the button's hole
        Cylinder(5.2, FACE, align=(Align.CENTER, Align.CENTER, Align.MAX), mode=Mode.SUBTRACT)

bodies = {"front_case": (case.part, (0.80, 0.81, 0.83))}
