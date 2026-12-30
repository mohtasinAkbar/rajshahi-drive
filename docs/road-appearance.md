# Road appearance

Road geometry remains driven by the existing OSM centerlines and resolved
width profiles. Appearance is added as separate surface and marking meshes;
the road centerlines and carriageway widths are not changed.

The renderer reuses tiled 256-pixel PBR textures and materials for asphalt,
concrete, paving stones, and earth-like surfaces. OSM `surface` tags select
concrete, paving-stone, and earth-like road materials when present; roads
without a surface tag use the asphalt material. Procedural color, roughness,
and low-amplitude bump maps provide restrained surface variation without
cracks or potholes.

Raised concrete footpaths and curb faces are generated along motorway, trunk,
primary, and secondary roads. Narrow shoulders are generated for other
drivable road classes. White edge markings and yellow two-way center dashes
are kept to the larger road classes; lane dividers require lane/one-way data.
Raised medians require an explicit `divided`, `dual_carriageway`, or `median`
tag, rather than being inferred from width alone.

Zebra stripes and stop bars are visual treatments generated where a mapped
main-road way joins a crossing OSM road at a shared geometry node. They are
not represented as surveyed OSM crossing-control data. Turning arrows are
only added for unambiguous `turn:lanes`, `turn:lanes:forward`, or
`turn:lanes:backward` values. The current Rajshahi extract has no mapped
turn-lane or crossing-control tags, so arrows are not fabricated.
