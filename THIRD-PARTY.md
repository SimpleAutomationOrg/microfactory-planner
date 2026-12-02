# Models of other makers' products

The MIT licence in `LICENSE` covers the software, the documentation and
the designs made for this project. The shapes below are models of products
made by others. They are here so the simulated cell looks like, and
collides like, a real one; the licence does not extend to them, and each
remains its maker's.

| What | Where | Whose |
|---|---|---|
| Robot arm, the link meshes | `cell_fr3/arm/` | Fairino — converted from the maker's published robot description (`fairino_description`) |
| Wrist camera | `cell_fr3/meshes/oak_camera.*` | Luxonis |
| Force/torque sensor and its cable plug, as part of the flange stack | `cell_fr3/meshes/ft_sensor.*`, `cell_fr3/meshes/m12_5pin_plug.*` | their makers |
| Servo inside the screwdriver | `cell_fr3/kit/grippers/screwdriver_p0/` | its maker |
| 40 mm suction cup on the big cup tool | `cell_fr3/kit/grippers/bigcup_p0/` | its maker |
| Screw feeder, an approximate envelope | `applications/demo-application/items/screw_feeder/` | its maker |

An application's copy of the kit (`applications/<name>/grippers/`) carries
the same shapes.

If you are the maker of one of these and want a model removed or
replaced by a plain stand-in, open an issue.
