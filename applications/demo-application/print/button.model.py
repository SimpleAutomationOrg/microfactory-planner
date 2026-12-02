# button.model.py — the push button of the generic enclosure
# (front_case.model.py): a round cap that shows through the front shell's
# 10.4 mm hole, a flange that keeps it in, and a stem that presses the
# switch on the board. Millimetres. Drawn as it lies on a tray: the cap's
# face down on z 0, the hollow side and the stem up; 4.7 high.
from build123d import *

with BuildPart() as button:
    Cylinder(5.0, 3.7, align=(Align.CENTER, Align.CENTER, Align.MIN))            # the cap
    fillet(button.edges().group_by(Axis.Z)[0], radius=0.8)
    with Locations((0, 0, 3.7)):
        Cylinder(6.2, 1.0, align=(Align.CENTER, Align.CENTER, Align.MIN))        # the flange
    with Locations((0, 0, 4.7)):
        Cylinder(3.6, 3.4, align=(Align.CENTER, Align.CENTER, Align.MAX), mode=Mode.SUBTRACT)   # hollow
    with Locations((0, 0, 1.3)):
        Cylinder(1.2, 3.4, align=(Align.CENTER, Align.CENTER, Align.MIN))        # the stem

bodies = {"button": (button.part, (0.16, 0.17, 0.19))}
