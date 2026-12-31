# Grab handle with two load cases: notes

- **Level:** Hard
- **Expected:** Solvable

## Where the numbers come from

| Value | Where it comes from |
| --- | --- |
| Lean 980.67 N | 100 kg in the request × 9.80665 m/s² (standard gravity, defined by the 3rd CGPM, 1901) |
| Pull 294.2 N | 30 kgf in the request. 1 kgf = 9.80665 N by definition |
| Safety factor, deflection 0.2 mm, mass, size, wall, overhang | The request |
| The mounts, 99 to 101 mm apart | The bolts are 100 mm apart, from the request. With 1 mm of room on each side |

### Material

| Property | Value | Source |
| --- | --- | --- |
| Density | 2.67 g/cm³ | density: EOS AlSi10Mg data sheet; stiffness and yield: Renishaw AlSi10Mg-0403 data sheet |
| Young's modulus | 68 GPa | density: EOS AlSi10Mg data sheet; stiffness and yield: Renishaw AlSi10Mg-0403 data sheet |
| Yield strength | 206 MPa | density: EOS AlSi10Mg data sheet; stiffness and yield: Renishaw AlSi10Mg-0403 data sheet |

Copied from `alsi10mg-lpbf-as-built` in the [material list](../../../worker/src/Patina.Checks/Materials/materials.yaml), which gives each value's condition and full reference. The direction each value was measured in differs between values, so check its condition there before relying on it.

## Hand check

A handle is a portal frame: two legs stand out from wall plates, and a grip joins them, leaving room for fingers. A horizontal grip with a flat underside would break the 45° overhang limit, since z is the build direction, so the grip and legs are square bars of 16 mm turned 45°, diamonds. Each leg is 30 mm long, on a plate 5 mm thick, 25 mm wide and 40 mm tall. The grip spans 100 mm between the legs' centres.

How stiff the legs are decides how much the grip's ends are held, so take the weaker case, a grip resting on its legs, for strength and movement.

- Lean, grip simply supported: M = F L / 4 = 980.67 × 100 / 4 = 24,517 N·mm, Z = 16³ / (6√2) = 482.7 mm³, σ = 50.8 MPa, safety factor 206 / 50.8 = 4.1
- Lean movement: the grip sags F L³ / (48 E I) = 980.67 × 100³ / (48 × 68,000 × 5,461) = 0.055 mm, with I = 16⁴ / 12 = 5,461 mm⁴. Each leg bends as a 30 mm cantilever under half the load: 490.3 × 30³ / (3 × 68,000 × 5,461) = 0.012 mm. Together 0.067 mm, under 0.2 mm.
- Pull: the grip bends the other way with the same Z, σ = 294.2 × 100 / 4 / 482.7 = 15.2 MPa, safety factor 13.5. The legs are in tension, at 147.1 / 256 = 0.6 MPa.
- Size: plate 5 mm, leg 30 mm and half the grip's diagonal 11.3 mm make 46.3 mm out from the wall, inside 50 mm. The plates' outer edges are 125 mm apart, inside 130 mm.
- Volume: 100 × 16² + 2 × 30 × 16² + 2 × 25 × 40 × 5 = 50,960 mm³, mass 136 g, under 150 g

The handle passes both load cases, with mass the tightest limit. A design must pass every load case, so this tests that the agent checks both.

## Known workable design

[design.cs](design.cs). A square grip on two legs, all standing on the build plate, with one bolt above each leg.

**Measured by Patina:** 138 g. Every check that Patina has passes, with 0.125 mm voxels. It passed again with voxels half that size. `left_mount` and `right_mount` are the bolt's hole and the back of the plate. In the real part the wall can only push on that back, so the hand check below doesn't treat it as glued down.

**By hand,** because Patina can't check strength or movement yet:

- Lean, grip resting on its legs: 980.67 × 100 / 4 / (12 × 17² / 6) = 42.4 MPa, so the safety factor is 206 / 42.4 = **4.9**.
- Lean, wall plates: each pushes on the wall at its lower edge and hangs on its bolt, 31 mm above, with 696 N. Between the bolt and the leg, 14 mm lower, the plate bends: 696 × 14 / (25 × 8² / 6) = 36.5 MPa. A 5 mm plate would not have been enough.
- Lean, movement: 0.06 mm in the grip, 0.02 mm in the legs, 0.04 mm from the plates tilting and 0.01 mm from shear, so about **0.14 mm**, under 0.2 mm.
- Pull: 294.2 × 100 / 4 / (17 × 12² / 6) = 18.0 MPa in the grip, and 16.9 MPa in the plate beside the bolt.
