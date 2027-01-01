// What read_docs tells an agent about Patina's building blocks, regions and fluids (#20, #21, #71, #72). A test compares it with the C# code in
// worker/src/Patina.Sdk, so it can't fall behind.

export const BLOCKS_GUIDE = `Building blocks for models. Use these before writing your own shapes: their sizes are tested, and they know their own faces.
Each is in Patina.Sdk, needs no "using" beyond "using Patina.Sdk;", and gives a Voxels when you call Build(lib). Sizes are in mm.
Walls need at least 3 voxels, so 1.5 mm at 0.5 mm voxels. For a wall of 1 mm, build and check with voxelSizeMm 0.33 or less. A size outside the valid range stops the build and says what to change.

- new Plate(Vector3 min, Vector3 max) { CornerRadius = 0 }
  A box. CornerRadius rounds the four corners of its two largest faces, up to half the shorter side.
  Face(lib, direction): one flat face, where direction is an axis such as Vector3.UnitZ for the top.
- new BoltHole(Vector3 start, Vector3 axis, float diameter, float length) { Teardrop = false, TeardropAngle = 50, Past = 0 }
  A round hole to subtract. It cuts a little past both ends. Give length the full thickness that it goes through.
  Teardrop gives a hole on its side a pointed top, which prints without supports. TeardropAngle is from 40 to 80.
  Past makes it reach further past both ends. If a face isn't square to the hole, use half the diameter × tan(slant) or more.
  Wall(lib): the wall of the hole.
- new Boss(Vector3 foot, Vector3 axis, float diameter, float height) { Hole = 0, Root = 1 }
  A round post. Hole is the diameter of a hole down its middle, of at least 3 voxels, which ends at the foot.
  End(lib): its flat end. Side(lib): its round outside.
- new Rib(Vector3 corner, Vector3 first, Vector3 second, float thickness) { Root = 1 }
  A triangle between two square faces. first and second go from the corner to its two ends, and corner is in the middle of
  its thickness. For a shelf printed level, make the sloping edge a little steeper than the overhang limit, and the rib as wide
  as the shelf: beside a thin rib the shelf still hangs, and fails overhang_angle. If that is too heavy, make the shelf as narrow
  as the rib, not the rib thinner. This one prints without supports, with a slope of 49° under all of the shelf:
    var wall = new Plate(new(0, 0, 0), new(4, 24, 40));
    var shelf = new Plate(new(3, 6, 36), new(30, 18, 40));
    var rib = new Rib(new(4, 12, 36), new(26, 0, 0), new(0, 0, -30), 12);
  Edge(lib): the sloping face.
- new Fillet(Vector3 start, Vector3 edge, Vector3 first, Vector3 second, float radius) { Root = 1 }
  Rounds an inside edge. edge runs from start to the other end. first and second point away from it along the two faces.
  Don't use it to support an overhang: it is level at the top.
  Curve(lib): the rounded face.
- new GyroidInfill(float cell, float wall) { Origin = Vector3.Zero }
  Fill(shape) gives a gyroid inside any shape. wall is at most 0.35 of cell. It can leave loose pieces and sealed pockets, so
  let the shape reach 1 mm into solid material, and check single_body and trapped_powder.
- new GyroidBlock(Vector3 min, Vector3 max, float cell, float wall) { Rim = 2, Drain = 2, DrainAxis = 0 }
  A box of gyroid with a solid rim and holes that let powder out. Drain is their diameter. DrainAxis is 0, 1 or 2 for x, y or z.
  Face(lib, direction): one face of the rim.
- new GyroidCore(Vector3 min, Vector3 max, float cell, float wall) { Rim = 2, Header = 4, Port = 6, Window = 8 }
  A whole block in which two fluids exchange heat through gyroid walls. The first fluid goes in and out through the ends, along x.
  The second goes in and out through the top, near the ends. Build(lib) gives the solid, with both spaces cut out of it.
  Space(lib, isFirst): where one fluid flows, for Fluids.Fill.
  Mouth(lib, isFirst, atEnd): one port, for Fluids.Open. atEnd is the one with the higher x.
  Header is how deep the headers are, Port their diameter, and Window how far the ones at the top reach along x. Use voxels of at
  most a quarter of wall, a wall of at most a seventh of cell, and one 10% thicker than min_fluid_wall asks for. min and max are the outside: one cell has to fit between the headers.
- new BeamLattice(Vector3 min, Vector3 max, float cell, float beam) { Angle = 50 }
  A box of crossed round beams, open everywhere. beam is at most 0.35 of cell. Angle is the least angle to the build plate,
  from 20 to 75. One cell is about cell × 1.41 × tan(Angle) high, and at least one has to fit.
  Face(lib, direction): the ends of the beams in one face.
- new Channels(Vector3 start, Vector3 end, Vector3 across, float width, float height) { Count = 1, Wall = 1, Round = false }
  One straight channel, or a row of Count equal ones side by side, to subtract. start and end are in the middle of the row, and
  across is the direction of the width, in which the row lies. Wall is the solid between two of them. A Round one has the
  same width and height, its diameter.
  StartMouth(lib), EndMouth(lib): shapes for Fluids.Open, for a row that begins or ends at the outside of the part.
- new Fins(Vector3 foot, Vector3 up, Vector3 along, float thickness, float gap, int count) { Root = 1, Tip = 0 }
  Equal flat fins. foot is in the middle of the row, up goes from the face to the tips, and along is as long as the fins.
  Add them to a face, or subtract them from a channel's shape before you cut it. Tip = 1 joins them to the opposite side too.
- new Manifold(Channels row, Vector3 port, float diameter) { AtEnd = false, Depth = 5, Extra = 0 }
  The space that joins the ends of a row to one round port. port is the middle of the port in the outer face, straight out
  from a side of the space. Depth is how far the space goes on from the channels, and Extra makes it higher than they are.
  Mouth(lib): a shape for Fluids.Open.

Root is how far a block reaches into the parts it stands on, so that they join. Keep it below their thickness.

Regions are named places on the part, which loads, supports and limits in requirements.yaml refer to:

  public Regions Regions { get; } = new();              // in the class, exactly like this, or the marks are lost
  ...
  Regions.Mark("bolt_holes", hole.Wall(lib));           // in Build. The same name again adds to it.
  Regions.Mark("load_face", plate.Face(lib, Vector3.UnitZ));

- Mark every region that requirements.yaml names, where the user means it to be. A check fails to start without them.
- A region is the part's final surface inside the shape you give. Your own shape has to reach a little to both sides of the
  surface. Patina measures the area and position itself and shows the user both, and any change between versions.
- Keep a region the same place when you change the design. If it has to get smaller or move, tell the user.

Fluids are for a part that something flows through, such as a heat exchanger. Leave them out of any other part:

  public Fluids Fluids { get; } = new();                // in the class, exactly like this, or the marks are lost
  ...
  var hot = channel.Build(lib);                         // in Build. The whole inside of the channel, and a bit past the part
  part.BoolSubtract(hot);                               // first, or a skin can be left over its mouth
  hot.BoolIntersect(block);                             // ended where the channel leaves the part
  Fluids.Fill("hot", hot);                              // where the fluid flows. The same name again adds to it.
  Fluids.Open("hot_in", "hot", mouth.Build(lib));       // where it enters or leaves, across the mouth of the channel

With the blocks, one side of a heat exchanger is a row, a manifold at each end, and the same shape cut and marked. Give the
other side a layer of its own, above or below, and swap its in and out for counterflow. This one needs voxels of 0.25 mm:

  var row = new Channels(new(0, 0, 0), new(40, 0, 0), Vector3.UnitY, 3, 3) { Count = 5, Wall = 1 };
  var first = new Manifold(row, new(-3, 0, -5), 5) { Depth = 6 };                  // the block's lower face is at z = -5
  var last = new Manifold(row, new(43, 0, -5), 5) { Depth = 6, AtEnd = true };
  var cold = row.Build(lib);
  cold.BoolAdd(first.Build(lib));
  cold.BoolAdd(last.Build(lib));
  part.BoolSubtract(cold);
  cold.BoolIntersect(block);
  Fluids.Fill("cold", cold);
  Fluids.Open("cold_in", "cold", first.Mouth(lib));
  Fluids.Open("cold_out", "cold", last.Mouth(lib));

For a gyroid core, all of that is one block. In counterflow:

  var core = new GyroidCore(new(0, 0, 0), new(60, 24, 32), 8, 1);                  // needs voxels of 0.25 mm
  var part = core.Build(lib);
  Fluids.Fill("hot", core.Space(lib, true));
  Fluids.Open("hot_in", "hot", core.Mouth(lib, true, atEnd: false));
  Fluids.Open("hot_out", "hot", core.Mouth(lib, true, atEnd: true));
  Fluids.Fill("cold", core.Space(lib, false));
  Fluids.Open("cold_in", "cold", core.Mouth(lib, false, atEnd: true));
  Fluids.Open("cold_out", "cold", core.Mouth(lib, false, atEnd: false));

- What Build returns is the solid. Mark each fluid that requirements.yaml names, with its inlet and its outlet.
- Cut the same shape out of the part that you give Fluids.Fill. The build stops if two fluids share any space, if something
  solid is in a fluid's space, or if the space is more than a voxel larger than the channel. The message says where.
- Round or smooth the shape of a channel first, and then cut and mark that same shape. Rounding the part afterwards moves its
  surface away from the space that you marked.
- An opening is a shape across the whole mouth of its channel, such as a short BoltHole or Plate a little wider than the mouth. It
  reaches 2 to 4 voxels into its own fluid's space, and into no other fluid's. If other channels are close, intersect it with
  the space of its fluid. One name can cover a row of separate channels, but only one mouth of each. separate_fluids finds what
  else an opening covers, and is then "Inconclusive".
- A port, counterbore or chamfer at the end of a channel is part of its space, so mark it with Fluids.Fill too, up to the face of
  the part. End pins in a channel at least 2 voxels before its mouth, or it looks like several mouths. Put mouths on a flat face,
  not in a pocket, between flanges, in an inner corner or beside a wall that stands in front of it: two fluids that open into
  one such place are "Inconclusive".
- separate_fluids checks that no fluid leaks and that no channel is blocked, on the finished part. Leave walls of at least 3
  voxels between fluids, better 4, and lead every channel somewhere: a pocket over about 3 times as long as it is wide counts
  as blocked. End a header where its last channel is, and fill the pockets where a wall cuts a lattice.
- pressure_drop and heat_transfer measure the channels on the finished part and put them into formulas. Straight, equal, round
  or rectangular channels at least 8 voxels across, all side by side, give the best number. For a bent channel or fins that end
  in the middle it is only a rough guide, and so is the heat in a lattice. The pressure drop of a lattice that repeats along x,
  y or z comes from a simulated flow instead, without ports and headers, and can take the whole time limit. They are always
  "Inconclusive" for now, so never say that the part meets them. estimate has the same formulas, to choose sizes before you
  build.
- At most 8 fluids and 32 openings.`;
