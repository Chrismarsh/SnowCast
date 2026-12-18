# Dataset inventory

This inventory records public ECCC identifiers and descriptive labels reviewed
on 16 December 2026. The picker adds SnowCast project catalogues at runtime
and keeps the earlier Datamart HRDPS series as a separate choice.

The data page shares the description and official documentation in
[`productGuide.ts`](../productGuide.ts) across services with the same product
key. Add an entry when introducing a new key. [`fieldGuide.ts`](../fieldGuide.ts)
explains individual quantities and statistics, with tests for the land presets,
climate layers and common identifiers. Check that a shared definition still
applies to each level and statistic before adding a label. Fields without a
definition show the dataset context and available metadata.

- [Weather WCS](https://geo.weather.gc.ca/geomet?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCapabilities)
  and [Climate WCS](https://geo.weather.gc.ca/geomet-climate?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCapabilities)
  provide the coverage IDs in `weather.tsv` and `climate.tsv`. Matching WMS
  layers supply labels, units and geographic bounds. The map clips approximate
  bounds to ±85° and uses the original grid outlines for supported land models.
- [GeoMet collections](https://api.weather.gc.ca/collections?f=json) supply
  `api.tsv`. Collection IDs lead to per-collection schemas and region queries.
- [HPFX](https://hpfx.collab.science.gc.ca/) supplies `hpfx.tsv`. A field
  denotes a filename token or product path in the named folder. Surface,
  1.5 m, 2 m, 10 m and 40 m entries were retained from the sampled archives.
  Dates, runs and forecast leads can differ from one file to the next.
- [ECCC data licence](https://eccc-msc.github.io/open-data/licence/readme_en/)

Each UTF-8 table has one tab-delimited line per field. The first four columns
are required. Empty trailing columns can be omitted. The dataset ID refers to
a product in `products.json`. The optional `row` key groups another source onto
the same line when the product and grid match. An HPFX `path` is relative to
the archive's WXO-DD directory, except for coastal outlooks. The `dated` flag
associates a product with the HPFX root's rolling directory range.

When refreshing identifiers, compare against the two WCS CoverageId lists,
the API collection IDs and representative HPFX source listings. Update
the table, product metadata, expected counts and provider-specific tests
together. Check both script languages against a small selection. Adding a
row never authorizes the Python service to fetch a coverage. Keep that
allowlist separate. See the [date refresh instructions](../../../extract/README.md#keep-the-date-column-current).
