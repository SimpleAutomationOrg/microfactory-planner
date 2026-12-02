# holder.model.py — the assembly holder: a pocket the enclosure is built up
# in, shell by shell. Millimetres, z up; origin under the middle, on the
# table. It stands on the holder's base plate, set 1 mm into it: z 3 .. 16.
#
#  - the pocket is 74.5 x 48.1 for a 74.1 x 47.8 shell: 0.2 mm clear a side
#    along its length, 0.15 across; its floor at z 6, its rim at z 16, with
#    a lead-in bevel all round;
#  - the pocket's corners are relieved, so a shell's corner never rides up
#    on a printed inside corner;
#  - a scallop in the middle of each long wall, down to 2 mm above the
#    floor, to lift the device out by hand.
from build123d import *

BX, BY = 80.5, 54.1
Z0, FLOOR, RIM = 3.0, 6.0, 16.0
PX, PY = 74.5, 48.1

with BuildPart() as holder:
    with BuildSketch(Plane.XY.offset(Z0)):
        RectangleRounded(BX, BY, 3)
    extrude(amount=RIM - Z0)
    with BuildSketch(Plane.XY.offset(FLOOR)):                    # the pocket
        Rectangle(PX, PY)
        with Locations(*[(x, y) for x in (-PX / 2 + 0.5, PX / 2 - 0.5) for y in (-PY / 2 + 0.5, PY / 2 - 0.5)]):
            Circle(1.2)                                          # relieved corners
    extrude(amount=RIM - FLOOR, mode=Mode.SUBTRACT)
    with BuildSketch(Plane.XY.offset(RIM)):                      # the lead-in
        Rectangle(PX + 1.6, PY + 1.6)
    extrude(amount=-0.8, mode=Mode.SUBTRACT, taper=45)
    for y in (-BY / 2, BY / 2):                                  # the scallops
        with Locations((0, y, RIM)):
            Cylinder(9, 8, rotation=(90, 0, 0), mode=Mode.SUBTRACT)

bodies = {"holder": (holder.part, (0.59, 0.64, 0.85))}
