# Offline OSM road snapshots

`update-rajshahi-roads.mjs` is a manual data-maintenance tool. The driving
application does not import it and does not contact Overpass while running.

## What the current project extent means

There is no City Corporation or Rajshahi Development Authority boundary file in
the project. The current `src/map.js` ground extent is calculated from geometry
in `public/map.json`, then padded by 32 metres. It is an extent of supplied map
features, not an administrative or planning boundary.

The extract has 492 highway ways. Their coordinate extent is approximately
24.3597229–24.3774458 latitude and 88.5806884–88.6260930 longitude, only a
central urban area. The wider geometry extent is dominated by relation
9462889, tagged `natural=water`, `water=river`; that relation is not a boundary
either. Neither extent should be described as Rajshahi City Corporation or the
wider metropolitan planning area.

No authoritative Rajshahi metropolitan planning polygon is bundled here. To
extract that area, obtain a verified boundary from the relevant planning
authority and provide it as GeoJSON. The script records the input file hash and
the supplied boundary name/source; it does not infer or manufacture a boundary.

## Run or refresh the local snapshot

The boundary must be a GeoJSON `Polygon`, `MultiPolygon`, or a
`Feature`/`FeatureCollection` containing those geometries. Polygon holes are
respected.

```powershell
node scripts/update-rajshahi-roads.mjs `
  --boundary "C:\gis\verified-rajshahi-planning-boundary.geojson" `
  --boundary-name "Rajshahi metropolitan planning area" `
  --boundary-source "Authority and boundary-document citation"
```

By default this writes:

- `data/rajshahi-roads.geojson`
- `data/rajshahi-roads.metadata.json`

Run the same command again when you want a newer OSM snapshot. The script does
not schedule updates or run during gameplay. The output is written to temporary
files and renamed into place after a successful extraction.

All OSM ways carrying a `highway` tag are requested, without filtering out
paths, service roads, construction statuses, or other highway categories.
Original way IDs, metadata, tags, and original node coordinates are retained.
A way is included when its original line intersects the supplied boundary; its
complete original geometry is kept, so a way crossing the boundary can have
coordinates on both sides. No clipped or interpolated OSM coordinates are
invented.

The extractor requests small Overpass bounding-box tiles sequentially,
deduplicates ways by OSM ID, filters each returned line against the exact
boundary polygon, and streams features to disk instead of accumulating the
whole output in memory. Per-response size is capped; reduce `--tile-size-km` if
an Overpass tile exceeds the cap. Public Overpass services can be busy, so the
default one-second delay, retries, and endpoint option are intentional. Respect
the selected endpoint's usage policy.

The GeoJSON coordinates remain WGS84 longitude/latitude. Metadata records the
Overpass timestamp(s), boundary hash/provenance, category counts, and OSM
attribution. The generated snapshot is not connected to the current driving
system.
