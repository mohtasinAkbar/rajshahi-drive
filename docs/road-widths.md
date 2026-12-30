# Road width sources and corrections

The centralized defaults live in [`config/road-widths.js`](../config/road-widths.js).
They are fallback estimates by OSM `highway` classification and configurable
lane-width estimates, not measured widths or claims of exact local dimensions.
The current OSM extract has no `width` tags; only ways with lane tags can use a
lane-derived estimate.

The width resolution order is:

1. Segment-specific manual override.
2. Whole-way manual override.
3. OSM `width` or `width:carriageway` value.
4. OSM `est_width` value.
5. OSM lane count multiplied by the configured lane estimate.
6. Configured highway-class estimate, then link/unknown fallback.

Explicit OSM width tags are marked `verified` as explicit mapped values;
`est_width`, lane-derived values, and class defaults are marked `estimated`.
“Verified” records provenance, not a guarantee of survey accuracy. Manual
entries must state their own status and source.

To correct a whole OSM way, add its way ID under `manualOverrides.ways`:

```js
manualOverrides: {
  ways: {
    '123456789': {
      widthMeters: 5.4,
      status: 'verified',
      source: 'Field survey, 2026-12-01',
    },
  },
  segments: {},
}
```

For a verified width that changes along a single OSM way, add entries under
`manualOverrides.segments[wayId]`. Segment keys are zero-based indices into
adjacent pairs in that way's original OSM geometry:

```js
segments: {
  '123456789': {
    '0': {
      widthMeters: 5.4,
      status: 'verified',
      source: 'Field survey, 2026-12-01',
    },
    '1': {
      widthMeters: 6.1,
      status: 'verified',
      source: 'Field survey, 2026-12-01',
    },
  },
}
```

Recheck segment indices after refreshing OSM data because ways can gain,
lose, or reorder geometry points. The debug overlay (B) shows each way's
width or min-max width in metres. It shows `mixed` when verified and estimated
segments occur on the same way; the individual segment profile retains each
segment's own status and source.
