<script lang="ts">
  import { onMount } from 'svelte';
  import type { TerrainMap } from '../lib/terrainMap';
  import OLMap from 'ol/Map';
  import View from 'ol/View';
  import TileLayer from 'ol/layer/Tile';
  import XYZ from 'ol/source/XYZ';
  import VectorLayer from 'ol/layer/Vector';
  import VectorSource from 'ol/source/Vector';
  import Cluster from 'ol/source/Cluster';
  import Feature from 'ol/Feature';
  import Point from 'ol/geom/Point';
  import { Circle, Fill, Stroke, Style, Text } from 'ol/style';
  import { fromLonLat, toLonLat, transformExtent } from 'ol/proj';
  import { defaults } from 'ol/control';
  import type { SnowStation } from '../lib/stations';
  import { basemaps, DEFAULT_BASEMAP, isTerrainBasemap, type BasemapId, type TerrainBasemapId } from '../lib/basemaps';
  import { displayPixelRatio, TileProgress } from '../lib/mapPerformance';
  import { MAP_MAX_ZOOM, type MapViewState } from '../lib/mapView';
  import { initialRenderer, isRendererPreference, RendererSelection, RENDERER_STORAGE_KEY, type RendererPreference } from '../lib/renderer';
  import { HlsSource } from '../lib/hlsSource';
  import { HLS_MIN_ZOOM, hlsWindow, initialHls, type HlsSettings, type HlsStatus, type HlsPick } from '../lib/hls';
  import { CaldasLayer, type CaldasStatus } from '../lib/caldas';
  import { SkiLayer, skiDescription, type SkiStatus } from '../lib/ski';
  import { ModelLayers } from '../lib/modelLayers';
  import type { ModelFrame } from '../lib/projects';
  import 'ol/ol.css';
  export let frames: ModelFrame[] = [];
  export let selectionId = '';
  export let opacity = 0.7;
  export let compact = false;
  export let hideZeroSnow = false;
  export let point: number[] | null = null;
  export let initialView: MapViewState | undefined = undefined;
  export let onviewchange: (view: MapViewState, extent: number[]) => void = () => {};
  export let bounds = [-132, 46.4, -109.8, 56];
  export let basemap: BasemapId = DEFAULT_BASEMAP;
  export let onpick: (point: number[]) => void;
  export let onready: (id: string, errors: string[]) => void;
  export let onerror: (error: string) => void;
  export let onslow: (id: string) => void = () => {};
  export let stations: SnowStation[] = [];
  export let stationsVisible = true;
  export let onstation: (station: SnowStation) => void = () => {};
  export let onstationcluster: (stations: SnowStation[]) => void = () => {};
  export let satellite: HlsSettings = initialHls();
  export let satelliteRevision = 0;
  export let onsatellitestatus: (status: HlsStatus, zoomedOut: boolean) => void = () => {};
  export let onsatellitepick: (pick: HlsPick | null) => void = () => {};
  export let caldasEnabled = false;
  export let caldasOpacity = .7;
  export let caldasRevision = 0;
  export let oncaldasstatus: (status: CaldasStatus) => void = () => {};
  export let skiEnabled = false;
  export let skiOpacity = .9;
  export let skiRevision = 0;
  export let skiURL = '';
  export let onskistatus: (status: SkiStatus) => void = () => {};
  let skiLayer: SkiLayer;
  let skiHover = '';
  let hoverPixel = [0, 0];
  let caldasLayer: CaldasLayer;
  let satelliteLayer: TileLayer<HlsSource>;
  let satelliteKey = '';
  let satelliteStatusFrame = 0;
  let target: HTMLDivElement;
  let terrainTarget: HTMLDivElement;
  let terrain: TerrainMap | undefined;
  let terrainActive = false;
  let terrainError = '';
  let terrainGeneration = 0;
  let terrainPitch = initialView?.pitch ?? 50;
  let terrainBearing = initialView?.bearing ?? 0;
  let map: OLMap;
  let mounted = false;
  let marker: VectorSource;
  let stationSource: VectorSource;
  let stationLayer: VectorLayer<Cluster>;
  let base: TileLayer<XYZ>;
  let baseLabels: TileLayer<XYZ>;
  let rendering: RendererSelection;
  let models: ModelLayers;
  let fitted = false;
  let baseProgress = new TileProgress();
  let baseMode = '';
  const options = new URLSearchParams(window.location.search);
  const lowDetail = options.get('detail') === 'low';

  export function setTerrainPitch(pitch: number) { terrain?.map.setPitch(pitch); }
  export function resetTerrain() { terrain?.map.easeTo({ bearing: 0, pitch: 0 }); }

  export function viewState(): MapViewState | undefined {
    if (terrain) return terrain.viewState();
    const view = map?.getView(), center = view?.getCenter(), zoom = view?.getZoom();
    if (!view || !center || zoom === undefined) return;
    const [lon, lat] = toLonLat(center, view.getProjection());
    if ([lon, lat, zoom].every(Number.isFinite)) return { lon, lat, zoom };
  }

  export function fit(duration = 400, targetBounds = bounds) {
    if (!map) return;
    if (terrain) {
      fitted = true;
      terrain.map.fitBounds([[targetBounds[0], targetBounds[1]], [targetBounds[2], targetBounds[3]]], { padding: 80, duration });
      return;
    }
    const view = map.getView();
    view.cancelAnimations();
    // Keep a user's chosen area if they navigate before the first COG is ready.
    fitted = true;
    view.fit(transformExtent(targetBounds, 'EPSG:4326', view.getProjection()), {
      padding: targetBounds === bounds ? [65, 30, 165, 30] : [110, 40, 180, 40],
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration,
    });
  }
  export function zoom(delta: number) {
    if (!map) return;
    fitted = true;
    if (terrain) { terrain.map.zoomTo(terrain.map.getZoom() + delta); return; }
    map.getView().animate({ zoom: (map.getView().getZoom() || 8) + delta, duration: 200 });
  }
  export function focusStation(station: SnowStation) {
    if (!map) return;
    fitted = true;
    if (terrain) { terrain.map.easeTo({ center: [station.lon, station.lat], zoom: Math.max(terrain.map.getZoom(), 10) }); return; }
    map.getView().animate({ center: fromLonLat([station.lon, station.lat]), zoom: Math.max(map.getView().getZoom() || 8, 11), duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250 });
  }
  export function retry() { models?.retry(); }

  export function diagnostics() {
    return JSON.stringify({ ...models?.diagnostics(), detail: lowDetail ? 'low' : 'automatic', hideZeroSnow,
      viewport: map?.getSize(), devicePixelRatio: window.devicePixelRatio, mapPixelRatio: map?.getPixelRatio(),
      projection: map?.getView().getProjection().getCode(), basemap, terrain: terrain?.viewState(), terrainError, basemapTiles: baseProgress.snapshot(),
      satellite: satellite.enabled ? { mode: satellite.mode, view: satellite.view, ...hlsWindow(satellite),
        ...satelliteLayer?.getSource()?.status(map.getView().calculateExtent(map.getSize()), map.getView().getResolution() || 1) } : { enabled: false },
    }, null, 2);
  }

  function setBasemap(mode: BasemapId) {
    if (baseMode === mode) return;
    baseMode = mode;
    void setTerrain(isTerrainBasemap(mode) ? mode : null);
    baseProgress = new TileProgress();
    const counter = baseProgress;
    const definition = basemaps[mode];
    for (const [layer, url] of [[base, definition.url], [baseLabels, 'labelsUrl' in definition ? definition.labelsUrl : undefined]] as const) {
      const old = layer.getSource();
      layer.setVisible(!!url);
      const source = url ? new XYZ({ ...definition, url, crossOrigin: 'anonymous', transition: 0 }) : null;
      source?.on('tileloadstart', e => counter.start(e.tile));
      source?.on('tileloadend', e => counter.end(e.tile));
      source?.on('tileloaderror', e => counter.end(e.tile, true));
      layer.setSource(source); old?.dispose();
    }
  }

  async function setTerrain(mode: TerrainBasemapId | null) {
    const generation = ++terrainGeneration;
    if (mode && terrain) { terrain.setBasemap(mode); return; }
    terrainError = '';
    if (!mode) {
      const view = terrain?.viewState();
      terrain?.dispose(); terrain = undefined; terrainActive = false; skiHover = '';
      target.style.width = ''; target.style.height = ''; map.updateSize();
      if (view) { map.getView().setCenter(fromLonLat([view.lon, view.lat])); map.getView().setZoom(view.zoom); }
      return;
    }
    try {
      const { TerrainMap } = await import('../lib/terrainMap');
      if (!mounted || generation !== terrainGeneration) return;
      // Project catalogues can finish loading and fit the flat map while the
      // 3D module downloads. Use that latest view, not the pre-import fallback.
      const view = viewState() || initialView || { lon: (bounds[0] + bounds[2]) / 2, lat: (bounds[1] + bounds[3]) / 2, zoom: 7 };
      // Canvas layers can be composited reliably, including after GPU buffer swaps.
      if (rendering.mode !== 'canvas') { rendering.mode = 'canvas'; models.retry(); }
      terrainActive = true;
      terrain = new TerrainMap(terrainTarget, map, { ...view, pitch: terrainPitch, bearing: terrainBearing }, () => {
        if (terrain) { terrainPitch = terrain.map.getPitch(); terrainBearing = terrain.map.getBearing(); if (fitted) onviewchange(terrain.viewState(), terrain.extent()); }
      }, message => terrainError = message, lonLat => {
        const pixel = terrain?.pixel(lonLat);
        if (pixel && pickStation(pixel)) return;
        onpick(lonLat);
      }, (lonLat, pixel) => {
        const flatPixel = lonLat && terrain?.pixel(lonLat);
        const feature = flatPixel && skiEnabled && skiOpacity > 0 ? map.forEachFeatureAtPixel(flatPixel, f => f, { layerFilter: l => l === skiLayer, hitTolerance: 4 }) : null;
        skiHover = feature ? skiDescription(feature) : ''; hoverPixel = pixel;
      }, mode);
      terrain.map.on('movestart', event => { if (event.originalEvent) fitted = true; });
    } catch (error) {
      terrain?.dispose(); terrain = undefined; terrainActive = false;
      target.style.width = ''; target.style.height = ''; map.updateSize();
      terrainError = `3D terrain could not start: ${error instanceof Error ? error.message : error}. Choose a 2D basemap to continue.`;
    }
  }

  function pickStation(pixel: number[]): boolean {
    const cluster = map.forEachFeatureAtPixel(pixel, feature => feature, { layerFilter: layer => layer === stationLayer, hitTolerance: 6 });
    if (!cluster) return false;
    const members = cluster.get('features') as Feature<Point>[];
    if (members.length === 1) onstation(members[0].get('station'));
    else onstationcluster(members.map(f => f.get('station')));
    return true;
  }

  onMount(() => {
    let savedRenderer: string | null = null;
    try { savedRenderer = localStorage.getItem(RENDERER_STORAGE_KEY); } catch { /* Session-only mode. */ }
    const requestedRenderer = options.get('renderer');
    const preference = initialRenderer(requestedRenderer, savedRenderer);
    if (isRendererPreference(requestedRenderer)) rememberRenderer(requestedRenderer);
    const probe = preference === 'canvas' ? null : document.createElement('canvas').getContext('webgl2');
    rendering = new RendererSelection(preference, !!probe, rememberRenderer);
    probe?.getExtension('WEBGL_lose_context')?.loseContext();
    // Terrain composites Canvas layers. Choose that renderer before COGs can
    // arrive, avoiding a cancelled first read when the 3D module finishes.
    if (isTerrainBasemap(basemap)) rendering.mode = 'canvas';
    base = new TileLayer({ preload: 0 });
    baseLabels = new TileLayer({ preload: 0, zIndex: 1 });
    satelliteLayer = new TileLayer({ zIndex: 20, preload: 0, cacheSize: 64, visible: false, minZoom: HLS_MIN_ZOOM - 0.001 });
    caldasLayer = new CaldasLayer(status => oncaldasstatus(status));
    skiLayer = new SkiLayer(status => onskistatus(status));
    marker = new VectorSource();
    stationSource = new VectorSource();
    const stationStyles = new globalThis.Map<string, Style>();
    stationLayer = new VectorLayer({ source: new Cluster({ distance: 32, source: stationSource }), zIndex: 40,
      style: feature => {
        const members = feature.get('features') as Feature[];
        const count = members.length, automated = count === 1 && (members[0].get('station') as SnowStation).automated;
        const key = `${count}:${automated}`;
        if (!stationStyles.has(key)) stationStyles.set(key, new Style({
          image: new Circle({ radius: count > 1 ? 12 : 5, fill: new Fill({ color: count > 1 || automated ? '#9b6b36' : '#fffdf7' }), stroke: new Stroke({ color: count > 1 ? '#fffdf7' : '#9b6b36', width: 1.7 }) }),
          text: count > 1 ? new Text({ text: String(count), fill: new Fill({ color: 'white' }), font: '600 10px sans-serif' }) : undefined,
        }));
        return stationStyles.get(key)!;
      },
    });
    map = new OLMap({
      target,
      pixelRatio: displayPixelRatio(window.devicePixelRatio, [target.clientWidth, target.clientHeight], lowDetail),
      controls: defaults({ zoom: false, rotate: false, attributionOptions: { collapsible: false } }),
      layers: [base, baseLabels, satelliteLayer, caldasLayer, skiLayer, stationLayer, new VectorLayer({
        source: marker, zIndex: 50,
        style: new Style({ image: new Circle({ radius: 7, fill: new Fill({ color: '#08777a' }), stroke: new Stroke({ color: 'white', width: 3 }) }) }),
      })],
      // Restore a shared view before loading tiles.
      view: new View({ projection: 'EPSG:3857', maxZoom: MAP_MAX_ZOOM,
        ...(initialView ? { center: fromLonLat([initialView.lon, initialView.lat]), zoom: initialView.zoom } : {}),
      }),
    });
    models = new ModelLayers(map, rendering, {
      ready: (id, errors) => onready(id, errors), error: message => onerror(message), slow: id => onslow(id),
    });
    fitted = !!initialView;
    if (!fitted) {
      // Start basemap requests alongside the catalogue. This provisional view
      // is still fitted to the actual project bounds when the first frame is
      // selected, and is not written into the shared URL.
      map.getView().fit(transformExtent(bounds, 'EPSG:4326', map.getView().getProjection()), {
        padding: [65, 30, 165, 30],
      });
    }
    map.on('moveend', () => {
      queueSatelliteStatus();
      const view = viewState();
      if (view && !terrainActive && fitted) onviewchange(view, transformExtent(map.getView().calculateExtent(map.getSize()), map.getView().getProjection(), 'EPSG:4326'));
    });
    map.on('change:size', () => { if (!terrainActive) map.setPixelRatio(displayPixelRatio(window.devicePixelRatio, map.getSize() || [1, 1], lowDetail)); });
    // Once the user navigates the provisional overview, keep that camera when
    // the catalogue arrives instead of replacing it with the domain fit.
    const navigate = () => { fitted = true; };
    map.on('pointerdrag', navigate);
    map.on('dblclick', navigate);
    target.addEventListener('wheel', navigate, { passive: true });
    map.on('singleclick', e => {
      const cluster = map.forEachFeatureAtPixel(e.pixel, feature => feature, { layerFilter: layer => layer === stationLayer, hitTolerance: 6 });
      if (cluster) {
        const members = cluster.get('features') as Feature<Point>[];
        if (members.length === 1) { onstation(members[0].get('station')); return; }
        const coordinates = members.map(f => f.getGeometry()!.getCoordinates());
        const extent = [Math.min(...coordinates.map(p => p[0])), Math.min(...coordinates.map(p => p[1])), Math.max(...coordinates.map(p => p[0])), Math.max(...coordinates.map(p => p[1]))];
        if ((map.getView().getZoom() || 0) >= 15 || Math.max(extent[2]-extent[0],extent[3]-extent[1]) < 1) onstationcluster(members.map(f => f.get('station')));
        else map.getView().fit(extent, { padding: [70,70,170,70], maxZoom: 15, duration: 250 });
        return;
      }
      onpick(toLonLat(e.coordinate, map.getView().getProjection()));
    });
    map.on('pointermove', e => {
      const feature = !e.dragging && skiEnabled && skiOpacity > 0 ? map.forEachFeatureAtPixel(e.pixel, f => f, { layerFilter: l => l === skiLayer, hitTolerance: 4 }) : null;
      skiHover = feature ? skiDescription(feature) : ''; hoverPixel = e.pixel;
      if (!e.dragging) target.style.cursor = map.hasFeatureAtPixel(e.pixel, { layerFilter: layer => layer === stationLayer, hitTolerance: 6 }) ? 'pointer' : ''; });
    const clearSkiHover = () => { skiHover = ''; };
    target.addEventListener('pointerleave', clearSkiHover);
    mounted = true;
    return () => { mounted = false; terrainGeneration++; terrain?.dispose(); target.removeEventListener('pointerleave', clearSkiHover); target.removeEventListener('wheel', navigate); cancelAnimationFrame(satelliteStatusFrame); base.getSource()?.dispose(); baseLabels.getSource()?.dispose(); satelliteLayer.getSource()?.dispose(); caldasLayer.dispose(); skiLayer.dispose(); models.dispose(); map.setTarget(undefined); map.dispose(); };
  });

  function queueSatelliteStatus() {
    if (!mounted || satelliteStatusFrame) return;
    satelliteStatusFrame = requestAnimationFrame(() => { satelliteStatusFrame = 0; updateSatelliteStatus(); });
  }
  function updateSatelliteStatus() {
    if (!mounted) return;
    const view = map.getView(), source = satelliteLayer.getSource();
    const zoomedOut = (view.getZoom() ?? 0) < HLS_MIN_ZOOM;
    const resolution = view.getResolution();
    if (satellite.enabled && source && resolution && !zoomedOut) {
      onsatellitestatus(source.status(view.calculateExtent(map.getSize()), resolution), false);
      onsatellitepick(point ? source.sample(fromLonLat(point), resolution) : null);
    } else {
      onsatellitestatus({ pending: 0, loaded: 0, empty: 0, failed: 0 }, zoomedOut);
      onsatellitepick(satellite.enabled && point && zoomedOut ? { state: 'zoom' } : null);
    }
  }
  function setSatellite(settings: HlsSettings, revision: number) {
    // Opacity updates reuse cached tiles. Disabling/date/view changes abort old work.
    const window = hlsWindow(settings);
    const key = settings.enabled ? JSON.stringify([window, settings.view, revision]) : '';
    if (key !== satelliteKey) {
      satelliteKey = key;
      const old = satelliteLayer.getSource();
      satelliteLayer.setSource(null); old?.dispose();
      if (settings.enabled) satelliteLayer.setSource(new HlsSource(window, settings.view, queueSatelliteStatus));
    }
    satelliteLayer.setVisible(settings.enabled);
    satelliteLayer.setOpacity(settings.opacity);
    queueSatelliteStatus();
  }

  function rememberRenderer(preference: RendererPreference) {
    try { localStorage.setItem(RENDERER_STORAGE_KEY, preference); } catch { /* Session-only mode. */ }
  }

  function updateMarker() {
    marker.clear();
    if (point) marker.addFeature(new Feature(new Point(fromLonLat(point, map.getView().getProjection()))));
  }

  $: if (mounted && !fitted && frames.length) { fit(0); updateMarker(); }
  $: if (mounted) models.show(frames, selectionId);
  $: if (mounted) models.setOpacity(opacity);
  $: if (mounted) models.setHideZero(hideZeroSnow);
  $: if (mounted) {
    point; updateMarker(); queueSatelliteStatus();
  }
  $: if (mounted) {
    setBasemap(basemap);
  }
  $: if (mounted) {
    stationSource.clear();
    stationSource.addFeatures(stations.map(station => new Feature({ geometry: new Point(fromLonLat([station.lon,station.lat])), station })));
  }
  $: if (mounted) stationLayer.setVisible(stationsVisible);
  $: if (mounted) setSatellite(satellite, satelliteRevision);
  $: if (mounted) skiLayer.configure(skiEnabled, skiOpacity, skiURL, skiRevision);
  $: if (!skiEnabled || skiOpacity === 0) skiHover = '';
  $: if (mounted) caldasLayer.configure(caldasEnabled, caldasOpacity, caldasRevision);
</script>
<div bind:this={terrainTarget} class="map-canvas" class:terrain-hidden={!terrainActive} aria-label="Interactive 3D snowpack map"></div>
<div bind:this={target} class="map-canvas" class:terrain-offscreen={terrainActive} aria-label="Interactive snowpack map"></div>
{#if terrainActive && !compact}<div class="terrain-tools surface"><label>Tilt <input aria-label="Terrain tilt" type="range" min="0" max="60" value={terrainPitch} on:input={e => setTerrainPitch(Number(e.currentTarget.value))}/></label><button on:click={resetTerrain}>Top down / north</button><span>Right-drag to rotate and tilt</span></div>{/if}
{#if terrainError}<div class="terrain-error surface" role="alert">{terrainError}</div>{/if}
{#if skiHover}<div class="ski-tooltip surface" role="tooltip" style:left={`${Math.min(hoverPixel[0] + 12, (map?.getSize()?.[0] || 400) - 220)}px`} style:top={`${Math.max(0, hoverPixel[1] - 36)}px`}>{skiHover}</div>{/if}
<style>
  .map-canvas{position:absolute;inset:0}
  .terrain-hidden{visibility:hidden;pointer-events:none}
  .terrain-offscreen{position:fixed!important;left:-10000px!important;top:0!important;pointer-events:none}
  .terrain-tools{position:absolute;top:80px;left:12px;bottom:auto;z-index:30;padding:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12px;max-width:calc(100% - 24px)}
  .terrain-tools label{display:flex;align-items:center;gap:6px}.terrain-tools input{width:90px}
  .terrain-error{position:absolute;top:90px;left:12px;z-index:40;padding:10px;max-width:450px}

  .ski-tooltip{position:absolute;z-index:45;pointer-events:none;max-width:210px;padding:6px 9px;font-size:12px;overflow-wrap:anywhere}
</style>
