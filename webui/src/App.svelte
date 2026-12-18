<script lang="ts">
  import snowflake from './assets/snowcast-snowflake.png';
  import { onMount, tick } from 'svelte';
  import Map from './components/Map.svelte';
  import ThemeControl from './components/ThemeControl.svelte';
  import ResponsivePanel from './components/ResponsivePanel.svelte';
  import { resolvedTheme } from './lib/theme';
  import Icon from './components/Icon.svelte';
  import AreaPicker from './components/AreaPicker.svelte';
  import Trend from './components/Trend.svelte';
  import HelpDialog from './components/HelpDialog.svelte';
  import StationPanel from './components/StationPanel.svelte';
  import StationControls from './components/StationControls.svelte';
  import CaldasControls from './components/CaldasControls.svelte';
  import type { CaldasStatus } from './lib/caldas';
  import SkiControls from './components/SkiControls.svelte';
  import type { SkiStatus } from './lib/ski';
  import SatelliteControls from './components/SatelliteControls.svelte';
  import { initialHls, hlsWindow, hlsParams, sceneLabel, type HlsSettings, type HlsStatus, type HlsPick } from './lib/hls';
  import { stationsForDomains, parseIndex, type SnowStation, type StationIndex } from './lib/stations';
  import { loadObservations, type ObservationDataset } from './lib/observations';
  import type { Asset, Catalogue, PointValue, Variable } from './lib/types';
  import { dateLabel, timeLabel, formatValue, normalizeCatalogue, seriesCSV, paletteColors } from './lib/data';
  import { differenceAsset, differenceVariable, differenceCSV, pointDifference, type MapAsset } from './lib/difference';
  import { historyDates, historySelection } from './lib/history';
  import { sampleSeries } from './lib/raster';
  import { initialScale, SCALE_STORAGE_KEY, scaleRequest, ViewportScale, type ViewportScaleState } from './lib/viewportScale';
  import { readViewport } from './lib/viewportRaster';
  import { basemaps, basemapIds, BASEMAP_STORAGE_KEY, initialBasemap, isBasemap, isTerrainBasemap } from './lib/basemaps';
  import { areaBounds, type Area } from './lib/areas';
  import { readMapView, mapViewParams, type MapViewState } from './lib/mapView';
  import { parseSite, loadProjects, combinedCatalogue, projectAsset, projectsAtPoint, focusedProject, framesForDay, dayKey, type ProjectCatalogue, type SiteManifest } from './lib/projects';

  const params = new URLSearchParams(window.location.search);
  const initial = new URLSearchParams(window.location.hash.slice(1));
  const initialMapView = readMapView(initial);
  const isDemo = params.get('demo') === '1';
  const legacyCatalogueURL = new URL(params.get('catalog') || (isDemo ? './demo/catalog.json' : './data/catalog.json'), document.baseURI).href;
  let catalogue: Catalogue | null = null;
  let projects: ProjectCatalogue[] = [];
  let siteMode = false;
  let siteTitle = 'SnowCast';
  let siteWarnings: string[] = [];
  let siteManifest: SiteManifest | undefined;
  let catalogueController: AbortController | undefined;
  let viewport: number[] | undefined;
  let viewZoom = initialMapView?.zoom ?? 0;
  let savedScale: string | null = null;
  try { savedScale = localStorage.getItem(SCALE_STORAGE_KEY); } catch { /* Session choice. */ }
  let scalePreference = initialScale(params.get('scale'), savedScale);
  let localScale: ViewportScaleState = { state: 'published' };
  const viewportScale = new ViewportScale(readViewport, value => localScale = value);
  function changeScale(enabled: boolean) {
    scalePreference = enabled ? 'local' : 'published';
    try { localStorage.setItem(SCALE_STORAGE_KEY, scalePreference); } catch { /* Session choice. */ }
    const url = new URL(window.location.href); url.searchParams.set('scale', scalePreference);
    window.history.replaceState(null, '', url);
  }
  let pointProjectId = initial.get('project') || '';
  let zoomProjectId = '';
  let renderingSignature = '';
  let loading = true;
  let error = '';
  let notice = '';
  let variableId = initial.get('variable') || 'swe';
  let showArchive = initial.get('history') === 'all';
  let requestedIndex = -1;
  let displayedIndex = -1;
  let displayId = '';
  let displayed: MapAsset | undefined;
  let displayedVariable: Variable | undefined;
  let mode: 'value' | 'difference' = initial.get('mode') === 'difference' ? 'difference' : 'value';
  let fromIndex = -1;
  let frameLoading = false;
  let slowFrameId = '';
  let opacity = 0.7;
  let hideZeroSnow = false;
  try { hideZeroSnow = localStorage.getItem('snowcast-hide-zero-snow') === 'true'; } catch { /* Session choice. */ }
  if (params.has('hideZeroSnow')) hideZeroSnow = params.get('hideZeroSnow') === '1';
  function changeZeroSnow(hide: boolean) {
    hideZeroSnow = hide;
    try { localStorage.setItem('snowcast-hide-zero-snow', String(hide)); } catch { /* Keep the session choice. */ }
    const url = new URL(window.location.href);
    url.searchParams.set('hideZeroSnow', hide ? '1' : '0');
    window.history.replaceState(null, '', url);
  }
  let savedBasemap: string | null = null;
  try { savedBasemap = localStorage.getItem(BASEMAP_STORAGE_KEY); } catch { /* Storage may be unavailable. */ }
  let automaticBasemap = params.get('basemap') === 'auto' || (!isBasemap(params.get('basemap')) && !isBasemap(savedBasemap));
  let basemap = initialBasemap(params.get('basemap'), savedBasemap, $resolvedTheme === 'dark');
  $: if (automaticBasemap) basemap = initialBasemap('auto', null, $resolvedTheme === 'dark');
  const mobileQuery = window.matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
  let mobile = mobileQuery.matches;
  type MobilePanel = 'places' | 'layers' | 'dates' | 'details' | 'menu' | null;
  let mobilePanel: MobilePanel = null;
  let desktopLayersOpen = false;
  $: basemapOpen = mobile ? mobilePanel === 'layers' : desktopLayersOpen;
  let viewPitch = initialMapView?.pitch ?? 50;
  function openPanel(panel: MobilePanel) { mobilePanel = panel; }
  function closePanel(panel: MobilePanel) { if (mobilePanel === panel) mobilePanel = null; }
  function openLayers(open = true) {
    if (mobile) mobilePanel = open ? 'layers' : null;
    else desktopLayersOpen = open;
  }
  function openHelp() { mobilePanel = null; tick().then(() => help.open()); }
  async function revealDate(index: number, _dateCount: number) {
    await tick();
    if (!mobile || mobilePanel !== 'dates') return;
    const track = document.querySelector<HTMLElement>('.date-track');
    const button = track?.querySelectorAll('button')[index];
    // Scroll only the date strip, keeping the map and sheet in place.
    if (track && button) track.scrollLeft = button.offsetLeft - (track.clientWidth - button.offsetWidth) / 2;
  }
  let caldasEnabled = params.get('caldas') === '1';
  const requestedCaldasOpacity = Number(params.get('caldasOpacity') ?? .7);
  let caldasOpacity = Number.isFinite(requestedCaldasOpacity) ? Math.max(0, Math.min(1, requestedCaldasOpacity)) : .7;
  let caldasRevision = 0;
  let caldasStatus: CaldasStatus = { loading: false };
  function changeCaldas(enabled: boolean, opacity: number) {
    caldasEnabled = enabled; caldasOpacity = opacity;
    const url = new URL(window.location.href);
    url.searchParams.set('caldas', enabled ? '1' : '0');
    url.searchParams.set('caldasOpacity', String(opacity));
    window.history.replaceState(null, '', url);
  }
  function refreshCaldas() { caldasRevision++; }
  let skiEnabled = params.get('ski') === '1';
  const requestedSkiOpacity = Number(params.get('skiOpacity') ?? .9);
  let skiOpacity = Number.isFinite(requestedSkiOpacity) ? Math.max(0, Math.min(1, requestedSkiOpacity)) : .9;
  let skiRevision = 0;
  let skiStatus: SkiStatus = { loading: false };
  const skiURL = new URL('./ski.geojson.gz', new URL(params.get('site') || './site.json', document.baseURI)).href;
  function changeSki(enabled: boolean, opacity: number) {
    skiEnabled = enabled; skiOpacity = opacity;
    const url = new URL(window.location.href);
    url.searchParams.set('ski', enabled ? '1' : '0');
    url.searchParams.set('skiOpacity', String(opacity));
    window.history.replaceState(null, '', url);
  }
  let satellite = initialHls(params);
  let satelliteRevision = 0;
  let satelliteStatus: HlsStatus = { pending: 0, loaded: 0, empty: 0, failed: 0 };
  let satelliteZoomedOut = true;
  let satellitePick: HlsPick | null = null;
  $: satelliteWindow = hlsWindow(satellite);
  function changeSatellite(settings: HlsSettings) {
    satellite = settings;
    const url = new URL(window.location.href); hlsParams(url.searchParams, settings);
    window.history.replaceState(null, '', url);
  }
  function refreshSatellite() { satelliteRevision++; satellite = { ...satellite }; }
  function satelliteProgress(status: HlsStatus, zoomedOut: boolean) { satelliteStatus = status; satelliteZoomedOut = zoomedOut; }
  let stationsVisible = false;
  try { stationsVisible = localStorage.getItem('snowcast-observations-visible') === 'true'; } catch { /* Session choice. */ }
  let observationDatasets: ObservationDataset[] = [];
  let observationDatasetId = initial.get('dataset') || '';
  try { observationDatasetId ||= localStorage.getItem('snowcast-observation-dataset') || ''; } catch { /* Session choice. */ }
  let registryLoading = true;
  let registryError = '';
  let registryController: AbortController | undefined;
  $: observationDataset = observationDatasets.find(d => d.id === observationDatasetId);
  let stationIndex: StationIndex | null = null;
  let stationLoading = false;
  let stationError = '';
  let stationController: AbortController | undefined;
  let selectedStation: SnowStation | null = null;
  let inspector: HTMLElement;
  let sharedStationApplied = false;
  let stationCluster: SnowStation[] = [];
  const sharedStation = initial.get('station');
  if (sharedStation) stationsVisible = true;
  let map: Map;
  let point: number[] | null = null;
  let series: PointValue[] = [];
  let querying = false;
  let pointController: AbortController | undefined;
  let playing = false;
  let speed = 1;
  let loop = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dialog: HTMLDialogElement;
  let help: HelpDialog;
  let dialogMode: 'data' | 'diagnostics' = 'data';
  let diagnosticText = '';
  let diagnosticRenderer = '';
  let copiedDiagnostics = false;

  function chooseBasemap(value: string) {
    if (!isBasemap(value)) return;
    automaticBasemap = false;
    basemap = value;
    try { localStorage.setItem(BASEMAP_STORAGE_KEY, value); } catch { /* Keep the session choice. */ }
    const url = new URL(window.location.href);
    url.searchParams.set('basemap', value);
    window.history.replaceState(null, '', url);
  }

  function refreshDiagnostics() {
    diagnosticText = map ? JSON.stringify({ ...JSON.parse(map.diagnostics()), colourScale: { preference: scalePreference, ...localScale } }, null, 2) : 'Map is not initialized yet.';
    diagnosticRenderer = map ? JSON.parse(diagnosticText).renderer : '';
    copiedDiagnostics = false;
  }
  function openDiagnostics() {
    refreshDiagnostics(); showDialog('diagnostics');
  }
  async function copyDiagnostics() {
    try { await navigator.clipboard.writeText(diagnosticText); copiedDiagnostics = true; }
    catch { copiedDiagnostics = false; }
  }
  function diagnosticURL(setting: string, value: string) {
    const url = new URL(window.location.href);
    url.searchParams.set(setting, value);
    return url.href;
  }
  const sharedLon = Number(initial.get('lon')), sharedLat = Number(initial.get('lat'));
  if (initial.has('lon') && initial.has('lat') && Number.isFinite(sharedLon) && Number.isFinite(sharedLat) && Math.abs(sharedLon) <= 180 && Math.abs(sharedLat) <= 90) point = [sharedLon, sharedLat];

  $: variables = catalogue?.variables || [];
  $: variable = variables.find(v => v.id === variableId) || variables[0];
  $: dates = historyDates(variable, catalogue, showArchive);
  $: hasArchive = historyDates(variable, catalogue, true).length > (catalogue?.window_days || 10);
  $: targetAsset = dates[requestedIndex]?.asset;
  $: fromAsset = dates[fromIndex]?.asset;
  $: selected = mode === 'difference' ? (fromAsset && targetAsset ? differenceAsset(fromAsset, targetAsset) : undefined) : targetAsset;
  $: legendProject = siteMode ? focusedProject(projects.filter(p => p.catalogue.variables.some(v => v.id === variable?.id)), viewport) : undefined;
  $: focusedVariable = legendProject?.catalogue.variables.find(v => v.id === variable?.id);
  $: publishedVariable = variable && focusedVariable ? { ...variable, range: focusedVariable.range } : variable;
  $: publishedMapVariable = publishedVariable && mode === 'difference' ? differenceVariable(publishedVariable) : publishedVariable;
  $: publishedSelection = siteMode ? framesForDay(projects, publishedVariable, selected?.datetime,
    mode === 'difference' ? fromAsset?.datetime : undefined) : {
      frames: selected && publishedMapVariable ? [{ project: projects[0]?.id || 'catalogue', name: projects[0]?.name || 'SnowCast', asset: selected, variable: publishedMapVariable }] : [], unavailable: [],
    };
  $: viewportScale.update(scaleRequest(projects, publishedVariable, viewport, viewZoom, mode, scalePreference, publishedSelection.frames));
  // Apply local bounds after constructing the difference palette, so a symmetric
  // range is not expanded a second time. Legend and every layer share this object.
  $: mapVariable = publishedMapVariable && localScale.range ? { ...publishedMapVariable, range: localScale.range } : publishedMapVariable;
  $: legendVariable = mapVariable;
  $: frameSelection = { ...publishedSelection, frames: publishedSelection.frames.map(frame => ({ ...frame, variable: mapVariable! })) };
  $: pointProjects = point ? projectsAtPoint(projects, point) : [];
  $: pointProject = pointProjects.find(p => p.id === pointProjectId) || pointProjects[0];
  $: pointDates = siteMode ? dates.map(d => ({ time: d.time, asset: pointProject ? projectAsset(pointProject, variableId, d.time) : undefined })) : dates;
  $: catalogueURL = pointProject?.url || projects[0]?.url || legacyCatalogueURL;
  $: pointDisplayTime = pointDates[displayedIndex]?.asset?.datetime;
  $: pointFromTime = displayed?.difference ? pointDates.find(d => d.time === displayed?.difference?.from.datetime)?.asset?.datetime : undefined;
  $: if (!loading) renderingChanged(JSON.stringify([selected?.id, frameSelection.frames.map(f => [f.asset.id, f.variable.range])]));
  $: domainBounds = catalogue?.bounds;
  $: stationBounds = projects.map(p => p.catalogue.bounds);
  $: nearbyKm = stationIndex?.nearby_km ?? 0;
  $: domainStations = observationDataset?.kind === 'realtime' ? stationIndex?.stations || [] : stationsForDomains(stationIndex?.stations || [], stationBounds, nearbyKm);
  $: if (stationIndex && catalogue && sharedStation && !sharedStationApplied && (!initial.get('dataset') || initial.get('dataset') === observationDatasetId)) {
    sharedStationApplied = true;
    const saved = domainStations.find(s => s.id === sharedStation);
    if (saved) selectStation(saved, !initialMapView);
  }
  $: colors = legendVariable ? paletteColors(legendVariable) : [];
  $: toPoint = series.find(p => p.time === displayed?.datetime);
  $: fromPoint = series.find(p => p.time === displayed?.difference?.from.datetime);
  $: currentValue = displayed?.difference ? pointDifference(fromPoint, toPoint) : toPoint?.value;
  $: firstValue = series[0]?.value;
  $: change = currentValue != null && firstValue != null ? currentValue - firstValue : null;
  $: stale = catalogue ? Date.now() - Date.parse(catalogue.latest_time) > 48 * 3600_000 : false;
  $: available = dates.filter(d => d.asset).length;
  $: enabledOverlays = Number(caldasEnabled) + Number(satellite.enabled) + Number(skiEnabled) + Number(stationsVisible);
  $: overlayIssue = !!(caldasEnabled && caldasStatus.error || satellite.enabled && satelliteStatus.failed || skiEnabled && skiStatus.error || stationsVisible && (stationError || registryError));
  $: firstAvailable = dates.findIndex(d => d.asset);
  $: lastAvailable = dates.reduce((last, day, i) => day.asset ? i : last, -1);
  $: if (mobile && mobilePanel === 'dates' && mode === 'value') revealDate(displayedIndex, dates.length);
  $: if (point && variable) query(point, pointDates);
  $: if (playing && !frameLoading) schedule(speed, requestedIndex, variableId);

  function chooseHistory(archive: boolean) {
    stop();
    const toTime = dates[requestedIndex]?.time, fromTime = dates[fromIndex]?.time;
    showArchive = archive;
    const list = historyDates(variable, catalogue, archive);
    const selection = historySelection(list, toTime, fromTime);
    requestedIndex = selection.to; fromIndex = selection.from;
    displayedIndex = list.findIndex(d => d.asset?.datetime === displayed?.datetime);
    const to = list[requestedIndex]?.asset, from = list[fromIndex]?.asset;
    const frame = mode === 'difference' && from && to ? differenceAsset(from, to) : to;
    frameLoading = frame?.id !== displayId; error = ''; slowFrameId = '';
  }

  async function load() {
    loading = true; error = ''; slowFrameId = ''; stop();
    catalogueController?.abort();
    const controller = new AbortController(); catalogueController = controller;
    try {
      siteWarnings = []; siteManifest = undefined; projects = []; catalogue = null; siteMode = false;
      if (!params.has('catalog') && !isDemo) {
        const siteURL = new URL(params.get('site') || './site.json', document.baseURI).href;
        const response = await fetch(siteURL, { cache: 'no-cache', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
        if (response.status !== 404 || params.has('site')) {
          if (!response.ok) throw new Error(`Site manifest returned HTTP ${response.status}`);
          siteManifest = parseSite(await response.json(), siteURL);
          siteMode = true; siteTitle = siteManifest.title;
          const result = await loadProjects(siteManifest, controller.signal);
          if (controller.signal.aborted) return;
          projects = result.projects; siteWarnings = result.warnings;
          catalogue = combinedCatalogue(projects, siteTitle, siteManifest.overview_ranges);
          if (!catalogue) throw new Error(siteWarnings.join('; ') || 'No projects have been published for this site yet.');
        }
      }
      if (!siteMode) {
        const response = await fetch(legacyCatalogueURL, { cache: 'no-cache', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
        if (!response.ok) throw new Error(`Catalogue request returned HTTP ${response.status}`);
        const raw = await response.json();
        if (controller.signal.aborted) return;
        catalogue = normalizeCatalogue(raw, legacyCatalogueURL);
        projects = [{ id: catalogue.domain?.id || 'catalogue', name: catalogue.domain?.name || catalogue.title,
          url: legacyCatalogueURL, catalogue }];
      }
      if (!catalogue) return;
      variableId = catalogue.variables.some(v => v.id === variableId) ? variableId : catalogue.variables[0].id;
      await tick();
      const v = catalogue.variables.find(v => v.id === variableId);
      const recent = historyDates(v, catalogue);
      const all = historyDates(v, catalogue, true);
      if ([initial.get('time'), initial.get('from')].some(t => t && all.some(d => d.asset && matchesTime(d.time, t)) && !recent.some(d => d.asset && matchesTime(d.time, t)))) showArchive = true;
      const list = historyDates(v, catalogue, showArchive);
      const sharedIndex = list.findIndex(d => d.asset && matchesTime(d.time, initial.get('time')));
      requestedIndex = sharedIndex >= 0 ? sharedIndex : list.reduce((last, d, i) => d.asset ? i : last, -1);
      const sharedFrom = list.findIndex(d => d.asset && matchesTime(d.time, initial.get('from')));
      fromIndex = sharedFrom >= 0 ? sharedFrom : defaultFrom(list, requestedIndex);
      if (mode === 'difference' && (initial.has('from') || initial.has('time')) && (sharedFrom < 0 || sharedIndex < 0)) {
        mode = 'value'; notice = 'The shared comparison dates are no longer in the published map history. Choose another pair.';
      }
      await tick(); if (!controller.signal.aborted) markPending();
    } catch (e) { if (!controller.signal.aborted) error = `Could not load simulation data. ${e instanceof Error ? e.message : ''}`; }
    finally { if (!controller.signal.aborted) loading = false; }
  }

  onMount(() => {
    if (params.get('panel') === 'about') {
      window.location.replace(new URL('./about.html', document.baseURI));
      return;
    }
    load();
    loadObservationRegistry();
    if (params.get('panel') === 'data') showDialog('data');
    if (params.get('panel') === 'help') help.open();
    if (params.get('panel') === 'diagnostics') openDiagnostics();
    const resize = () => { mobile = mobileQuery.matches; mobilePanel = null; desktopLayersOpen = false; };
    mobileQuery.addEventListener('change', resize);
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    return () => { stop(); viewportScale.dispose(); catalogueController?.abort(); pointController?.abort(); stationController?.abort(); registryController?.abort(); document.removeEventListener('visibilitychange', hide); mobileQuery.removeEventListener('change', resize); };
  });

  async function query(location: number[], days: { time: string; asset?: Asset }[]) {
    pointController?.abort();
    if (!projectsAtPoint(projects, location).length) { series = []; querying = false; return; }
    const controller = new AbortController(); pointController = controller;
    querying = true; series = [];
    try {
      const result = await sampleSeries(days.flatMap(d => d.asset ? [d.asset] : []), location, controller.signal);
      if (!controller.signal.aborted) series = days.map(d => ({ ...(result.find(r => r.time === d.asset?.datetime) || { value: null }), time: d.time, sourceTime: d.asset?.datetime }));
    } catch (e) { if (!controller.signal.aborted) notice = e instanceof Error ? e.message : 'Point query failed'; }
    finally { if (!controller.signal.aborted) querying = false; }
  }

  function matchesTime(time: string, other: string | null) { return !!other && (siteMode ? dayKey(time) === dayKey(other) : time === other); }
  function renderingChanged(signature: string) {
    if (signature === renderingSignature) return;
    renderingSignature = signature; frameLoading = !!selected; error = ''; slowFrameId = '';
  }
  function choosePointProject(location: number[]) {
    const candidates = projectsAtPoint(projects, location);
    pointProjectId = (candidates.find(p => frameSelection.frames.some(f => f.project === p.id)) || candidates[0])?.id || '';
  }
  function zoomProject(id: string) {
    stop(); zoomProjectId = id; closePanel('places');
    map?.fit(400, projects.find(p => p.id === id)?.catalogue.bounds || domainBounds);
  }

  function defaultFrom(list: { asset?: Asset }[], to: number) {
    const earlier = list.reduce((last, d, i) => i < to && d.asset ? i : last, -1);
    return earlier >= 0 ? earlier : list.findIndex(d => d.asset);
  }
  function chooseVariable(id: string) {
    if (id === variableId) return;
    const toTime = dates[requestedIndex]?.time, fromTime = dates[fromIndex]?.time;
    stop(); variableId = id; displayId = ''; displayed = undefined; displayedVariable = undefined;
    displayedIndex = -1; series = []; slowFrameId = '';
    const list = historyDates(variables.find(v => v.id === id), catalogue, showArchive);
    const selection = historySelection(list, toTime, fromTime);
    requestedIndex = selection.to; fromIndex = selection.from;
    frameLoading = true; error = '';
  }
  function markPending() {
    const to = dates[requestedIndex]?.asset, from = dates[fromIndex]?.asset;
    const frame = mode === 'difference' && from && to ? differenceAsset(from, to) : to;
    frameLoading = frame?.id !== displayId; error = ''; slowFrameId = '';
  }
  function chooseMode(next: typeof mode) {
    stop(); mode = next;
    if (!dates[fromIndex]?.asset) fromIndex = defaultFrom(dates, requestedIndex);
    markPending();
  }
  function selectFrom(index: number) {
    stop(); if (!dates[index]?.asset) return;
    fromIndex = index; markPending();
  }
  function swapDates() {
    stop(); [fromIndex, requestedIndex] = [requestedIndex, fromIndex]; markPending();
  }
  function select(index: number, manual = true) {
    if (manual) stop();
    if (!dates[index]?.asset) return;
    requestedIndex = index; markPending();
  }
  function ready(id: string, errors: string[] = []) {
    if (id !== selected?.id) return;
    displayed = selected; displayedVariable = mapVariable;
    displayId = id; displayedIndex = requestedIndex; frameLoading = false; error = errors.join('; '); slowFrameId = '';
    if (errors.length) stop();
    // Keep a copied address tied to the frame actually on screen, including playback.
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    modelSelectionParams(hash);
    url.hash = hash.toString();
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  }
  function failed(message: string) { error = message; frameLoading = false; stop(); }
  function step(delta: number) {
    let next = requestedIndex + delta;
    while (next >= 0 && next < dates.length && !dates[next].asset) next += delta;
    if (next >= 0 && next < dates.length) select(next);
  }
  function stop() { playing = false; if (timer) clearTimeout(timer); }
  function chooseArea(area: Area | null) {
    stop();
    openLayers(false);
    closePanel('places');
    map?.fit(400, area ? areaBounds(area) : domainBounds);
  }
  function togglePlayback() {
    if (playing) return stop();
    if (requestedIndex >= dates.length - 1) select(dates.findIndex(d => d.asset), false);
    playing = true;
  }
  function schedule(_speed: number, _index: number, _variable: string) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (!playing || frameLoading) return;
      let next = requestedIndex + 1;
      while (next < dates.length && !dates[next].asset) next++;
      if (next >= dates.length) {
        if (!loop) return stop();
        next = dates.findIndex(d => d.asset);
      }
      select(next, false);
    }, 1400 / speed);
  }
  async function loadObservationRegistry() {
    registryController?.abort();
    const controller = new AbortController(); registryController = controller;
    registryLoading = true; registryError = '';
    try {
      const result = await loadObservations(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
      if (controller.signal.aborted) return;
      observationDatasets = result.datasets;
      const choice = result.datasets.find(d => d.id === observationDatasetId) || result.datasets[0];
      changeObservationDataset(choice?.id || '');
    } catch (e) { if (!controller.signal.aborted) registryError = e instanceof Error ? e.message : 'Could not load observation datasets'; }
    finally { if (!controller.signal.aborted) registryLoading = false; }
  }
  function changeObservationDataset(id: string) {
    stationController?.abort(); stationLoading = false; stationError = '';
    stationIndex = null; stationCluster = []; selectedStation = null;
    observationDatasetId = id;
    try { localStorage.setItem('snowcast-observation-dataset', id); } catch { /* Session choice. */ }
    if (stationsVisible && id) loadStations(id);
  }
  async function loadStations(id = observationDatasetId) {
    const dataset = observationDatasets.find(d => d.id === id);
    if (!dataset) return;
    stationController?.abort();
    const controller = new AbortController(); stationController = controller;
    stationLoading = true; stationError = '';
    try {
      const response = await fetch(dataset.index, { cache: 'no-cache', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
      if (!response.ok) throw new Error(`Station index returned HTTP ${response.status}`);
      const next = parseIndex(await response.json());
      if (controller.signal.aborted) return;
      stationIndex = next;
    } catch (e) { if (!controller.signal.aborted) stationError = e instanceof Error ? e.message : 'Could not load station locations'; }
    finally { if (!controller.signal.aborted) stationLoading = false; }
  }
  function toggleStations(visible: boolean) {
    stationsVisible = visible;
    try { localStorage.setItem('snowcast-observations-visible', String(visible)); } catch { /* Session choice. */ }
    if (visible && !stationIndex && !stationLoading) loadStations();
  }
  function selectStation(station: SnowStation, focus = false) {
    stop(); selectedStation = station; choosePointProject([station.lon, station.lat]); point = [station.lon, station.lat]; notice = '';
    openLayers(false); stationCluster = [];
    if (mobile) openPanel('details');
    if (focus) map?.focusStation(station);
    tick().then(() => {
      if (!inspector || selectedStation?.id !== station.id) return;
      inspector.scrollTop = 0;
      inspector.querySelector('h1')?.focus({ preventScroll: true });
    });
  }
  function pick(p: number[]) { selectedStation = null; choosePointProject(p); point = p; notice = ''; if (mobile) openPanel('details'); }
  function showCluster(stations: SnowStation[]) { stationCluster = stations; openLayers(); tick().then(() => document.getElementById('station-search')?.focus()); }
  function selectTime(time: string) { select(dates.findIndex(d => d.time === time)); }
  function closePoint() { selectedStation = null; pointController?.abort(); point = null; series = []; querying = false; }
  function showDialog(mode: typeof dialogMode) { dialogMode = mode; stop(); dialog.showModal(); }

  function download() {
    if (!point) return;
    const projectId = siteMode ? pointProject?.id : undefined;
    const csv = displayed?.difference
      ? differenceCSV(fromPoint || { time: displayed.difference.from.datetime, value: null }, toPoint || { time: displayed.datetime, value: null }, point, variable?.unit || '', projectId)
      : seriesCSV(series, point, variable?.unit || '', projectId);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `snowcast-${projectId ? projectId + '-' : ''}${variable?.id}-${displayed?.difference ? 'difference' : 'point'}.csv`; a.click(); URL.revokeObjectURL(url);
  }
  function saveMapView(view: MapViewState, extent: number[]) {
    viewport = extent; viewZoom = view.zoom; viewPitch = view.pitch ?? 50;
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    mapViewParams(hash, view);
    url.hash = hash.toString();
    // Panning and zooming should not add entries to browser history.
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  }
  function modelSelectionParams(hash: URLSearchParams) {
    if (!displayed) return;
    hash.set('variable', variableId);
    if (siteMode && pointProject) hash.set('project', pointProject.id); else hash.delete('project');
    hash.set('time', displayed.datetime);
    // Clear comparison/archive settings when returning to a daily Value view.
    hash.delete('mode'); hash.delete('from'); hash.delete('history');
    if (showArchive) hash.set('history', 'all');
    if (displayed.difference) { hash.set('mode', 'difference'); hash.set('from', displayed.difference.from.datetime); }
  }
  async function share() {
    if (!displayed) return;
    // Include both states so the link overrides the recipient's saved choice.
    changeZeroSnow(hideZeroSnow);
    const hash = new URLSearchParams();
    modelSelectionParams(hash);
    if (point) { hash.set('lon', point[0].toFixed(6)); hash.set('lat', point[1].toFixed(6)); }
    const view = map?.viewState();
    if (view) mapViewParams(hash, view);
    if (selectedStation) { hash.set('station', selectedStation.id); hash.set('dataset', observationDatasetId); }
    const url = new URL(window.location.href);
    url.searchParams.set('basemap', basemap);
    url.searchParams.set('scale', scalePreference);
    url.hash = hash.toString();
    window.history.replaceState(null, '', url);
    try { await navigator.clipboard.writeText(window.location.href); notice = 'Link copied'; }
    catch { notice = 'The address bar now contains the shareable link.'; }
  }
</script>

{#snippet modelSettings()}
    <section class="settings-section">
      <h2>{mobile ? 'SnowCast layer' : 'Layer settings'}</h2>
      <label class="setting-row"><span>Opacity</span><input type="range" min="0" max="1" step="0.05" bind:value={opacity}/><span class="percentage">{Math.round(opacity * 100)}%</span></label>
      <label class="setting-row zero-snow"><span>Hide zero snow</span><input type="checkbox" checked={hideZeroSnow} onchange={event => changeZeroSnow(event.currentTarget.checked)} aria-describedby="zero-snow-help"/></label>
      <p id="zero-snow-help" class="small subtle">{mobile ? 'Make snow-free cells transparent in Value mode.' : 'Zero SWE and snow depth are transparent in Value mode. Point values and downloads keep their zeros.'}</p>
      <label class="setting-row zero-snow"><span>Adjust colours when zoomed in</span><input type="checkbox" checked={scalePreference === 'local'} onchange={event => changeScale(event.currentTarget.checked)} aria-describedby="local-scale-help"/></label>
      <p id="local-scale-help" class="small subtle">{mobile ? 'Use local colours when zoomed in. Value scales stay fixed across dates; Difference follows the selected pair.' : 'Local scales use the latest model date for Value maps and stay fixed during playback. Temperature includes negatives and zero. Difference scales follow the selected date pair and stay centred on zero. Zoom out or switch this off to use the published range.'}</p>
      <p class="small subtle" role="status" data-testid="local-scale-status">{localScale.state === 'local' ? (mode === 'difference' ? 'Local scale · selected date pair' : 'Local scale · fixed across dates') : localScale.state === 'loading' ? 'Estimating local scale…' : localScale.state === 'error' ? 'Local estimate unavailable · using published scale' : localScale.state === 'empty' ? (mode === 'value' && variable?.id !== 't' ? 'No positive snow samples here · using published scale' : 'No valid samples here · using published scale') : 'Published scale · fixed across dates'}</p>
    </section>
{/snippet}

{#snippet overlayStatus()}
      {#if skiEnabled && (skiStatus.loading || skiStatus.error)}
        <div class="satellite-caption surface" role="status" aria-label="Ski overlay status">
          <button class="text-button" onclick={() => openLayers()}>Ski runs &amp; lifts · Map layers</button>
          {#if skiStatus.error}<span class="satellite-error">{skiStatus.error} {skiStatus.retained ? 'Showing the previous data.' : ''} <button class="text-button" onclick={() => skiRevision++}>Retry ski overlay</button></span>
          {:else}<span>Loading ski overlay…</span>{/if}
        </div>
      {/if}
      {#if caldasEnabled}
        <div class="caldas-caption satellite-caption surface" role="status" aria-label="CaLDAS overlay status">
          <button class="text-button" onclick={() => openLayers()}>CaLDAS SWE · 2.5 km · Legend / settings</button>
          {#if caldasStatus.error}<span class="satellite-error">{caldasStatus.error} <button class="text-button" onclick={refreshCaldas}>Retry CaLDAS</button></span>
          {:else if caldasOpacity === 0}<span>CaLDAS layer hidden at 0% opacity.</span>
          {:else if caldasStatus.loading}<span><span class="spinner"></span> Loading CaLDAS…</span>{/if}
          {#if caldasStatus.time}<span>Analysis: {timeLabel(caldasStatus.time)} · Independent of model date</span>{/if}
        </div>
      {/if}
      {#if satellite.enabled}
        <div class="satellite-caption surface" role="status">
          <button class="text-button" onclick={() => openLayers()}>Sentinel-2 / Landsat · {satellite.view === 'snow' ? 'Snow false colour' : 'True colour'}</button>
          {#if satellite.opacity === 0}<span>Satellite layer hidden at 0% opacity.</span>
          {:else if satelliteZoomedOut}<span>Zoom in to load 30 m imagery.</span>
          {:else if satelliteStatus.failed}<span class="satellite-error">{satelliteStatus.error || 'Some satellite tiles failed.'} <button class="text-button" onclick={refreshSatellite}>Retry</button></span>
          {:else if satelliteStatus.pending}<span><span class="spinner"></span> Loading satellite imagery…</span>
          {:else if !satelliteStatus.loaded}<span>No clear observations in this view and date window.</span>
          {/if}
          <span>Search: {satelliteWindow.start}{satelliteWindow.start !== satelliteWindow.end ? ` → ${satelliteWindow.end}` : ''} UTC</span>
          {#if satelliteStatus.first}<span>Visible observations: {satelliteStatus.first}{satelliteStatus.first !== satelliteStatus.last ? ` → ${satelliteStatus.last}` : ''} · Click for exact date.</span>{/if}
        </div>
      {/if}
{/snippet}

{#snippet projectStatus()}
      <section class="project-status" aria-label="Project availability">
        <h2>Model projects</h2>
        <ul>{#each projects as project}
          {@const frame = frameSelection.frames.find(f => f.project === project.id)}
          <li><button class="text-button" onclick={() => zoomProject(project.id)}>{project.name}</button>
            <span class:unavailable={!frame}>{frame ? timeLabel(frame.asset.datetime) : (frameSelection.unavailable.find(message => message.startsWith(project.name + ':'))?.slice(project.name.length + 2) || 'No selected data')}</span></li>
        {/each}</ul>
        {#each siteWarnings as warning}<p class="query-error">{warning}</p>{/each}
        {#if siteWarnings.length}<button class="text-button" onclick={load}>Retry project catalogues</button>{/if}
      </section>
{/snippet}

<svelte:head><title>{siteTitle}</title></svelte:head>
<header class="app-header explorer-header">
  <a class="brand" href={window.location.pathname + window.location.search} aria-label="SnowCast home"><img class="brand-icon" src={snowflake} width="40" height="40" alt=""/><span>SnowCast</span></a>
  <ResponsivePanel {mobile} open={mobilePanel === 'menu'} title="Menu" onclose={() => closePanel('menu')}>
  <nav aria-label="Main navigation"><button class="active nav-explore" aria-current="page" onclick={() => dialog?.close()}>Explore</button><a href="./downloads.html">Data</a><a href="./about.html">About</a><button onclick={openHelp}>Help</button></nav>
  </ResponsivePanel>
  {#if catalogue?.sample_data}<span class="mobile-only demo-badge">Demo</span>{/if}
  <ThemeControl/>
  <button class="mobile-only icon-button mobile-menu" aria-label="Open menu" aria-haspopup="dialog" onclick={() => openPanel('menu')}><Icon name="menu"/></button>
  <span class:sample={catalogue?.sample_data} class="status-pill"><span class="status-dot"></span>{catalogue?.sample_data ? 'Demo · Synthetic data' : 'Daily simulations'}</span>
</header>

<main class="workspace">
  <section class="map-workspace" class:comparison={mode === 'difference'} aria-label="Map and playback">
    <Map compact={mobile} bind:this={map} frames={frameSelection.frames} selectionId={selected?.id || ''} initialView={initialMapView} onviewchange={saveMapView} {skiEnabled} {skiOpacity} {skiRevision} {skiURL} onskistatus={value => skiStatus = value} {caldasEnabled} {caldasOpacity} {caldasRevision} oncaldasstatus={value => caldasStatus = value} {satellite} {satelliteRevision} onsatellitestatus={satelliteProgress} onsatellitepick={value => satellitePick = value} {opacity} {hideZeroSnow} {point} {basemap} bounds={domainBounds || [-132, 46.4, -109.8, 56]} stations={domainStations} {stationsVisible} onstation={station => selectStation(station)} onstationcluster={showCluster} onpick={pick} onready={ready} onerror={failed} onslow={id => slowFrameId = id}/>
    <div class="map-toolbar">
      <ResponsivePanel {mobile} open={mobilePanel === 'places'} title="Places" onclose={() => closePanel('places')}>
      <div class="places-controls">
      {#if mobile}<div class="places-zoom" role="group" aria-label="Map zoom"><button class="outlined" aria-label="Zoom out" onclick={() => { map?.zoom(-1); closePanel('places'); }}><Icon name="minus"/>Zoom out</button><button class="outlined" aria-label="Zoom in" onclick={() => { map?.zoom(1); closePanel('places'); }}><Icon name="plus"/>Zoom in</button></div>{/if}
      {#if siteMode}<label class="project-picker surface"><span>Zoom to</span><select aria-label="Zoom to project" value={zoomProjectId} onchange={e => zoomProject(e.currentTarget.value)}><option value="">All projects</option>{#each projects as project}<option value={project.id}>{project.name}</option>{/each}</select></label>{/if}
      <AreaPicker inline={mobile} bounds={domainBounds} onchoose={chooseArea}/>
      {#if mobile && siteMode}{@render projectStatus()}{/if}
      </div>
      </ResponsivePanel>
      <div class="variable-tabs surface" role="group" aria-label="Map variable">{#each variables as v}<button class:active={variableId === v.id} aria-pressed={variableId === v.id} onclick={() => chooseVariable(v.id)}>{v.label}</button>{/each}</div>
    </div>
    <div class="map-tools"><div class="surface tool-pair"><button aria-label="Zoom in" onclick={() => map?.zoom(1)}><Icon name="plus"/></button><button aria-label="Zoom out" onclick={() => map?.zoom(-1)}><Icon name="minus"/></button></div><button class="surface icon-button" aria-label="Fit model domain" onclick={() => map?.fit()}><Icon name="target"/></button><button class="surface icon-button" aria-label="Choose map layers" aria-expanded={basemapOpen} aria-controls="basemap-picker" onclick={() => { openLayers(!basemapOpen); stationCluster = []; }}><Icon name="layers"/></button>
      {#if basemapOpen}<ResponsivePanel {mobile} open={mobilePanel === 'layers'} title="Map layers" onclose={() => openLayers(false)}><div class="basemap-picker surface" id="basemap-picker"><div class="basemap-heading"><strong>Map layers</strong><button class="icon-button" aria-label="Close map layers" onclick={() => openLayers(false)}><Icon name="close" size={14}/></button></div>{#if mobile}{@render modelSettings()}{/if}<label class="basemap-label" for="basemap-select">Basemap</label><select id="basemap-select" value={basemap} onchange={e => chooseBasemap(e.currentTarget.value)}>{#each basemapIds as id}<option value={id}>{basemaps[id].label}</option>{/each}</select><p>None hides the basemap; model data and stations remain available.</p>
      {#if mobile && isTerrainBasemap(basemap)}<section class="mobile-terrain" aria-label="3D terrain controls"><label>Tilt <input aria-label="Terrain tilt" type="range" min="0" max="60" value={viewPitch} oninput={e => map?.setTerrainPitch(Number(e.currentTarget.value))}/></label><button class="outlined" onclick={() => map?.resetTerrain()}>Top down / north</button></section>{/if}<CaldasControls enabled={caldasEnabled} opacity={caldasOpacity} status={caldasStatus} onchange={changeCaldas} onrefresh={refreshCaldas}/><SkiControls enabled={skiEnabled} opacity={skiOpacity} status={skiStatus} download={skiURL} onchange={changeSki} onrefresh={() => skiRevision++}/><SatelliteControls settings={satellite} onchange={changeSatellite} onrefresh={refreshSatellite}/><section class="observation-datasets" aria-label="Observation datasets"><label class="basemap-label" for="observation-dataset">Observations</label>
      {#if registryLoading}<p role="status">Loading observation datasets…</p>
      {:else if registryError}<p role="status">{registryError} <button class="text-button" onclick={loadObservationRegistry}>Retry</button></p>
      {:else if !observationDatasets.length}<p>No observation datasets have been published for this site.</p>
      {:else}<select id="observation-dataset" value={observationDatasetId} onchange={e => changeObservationDataset(e.currentTarget.value)}>{#each observationDatasets as dataset}<option value={dataset.id}>{dataset.label}</option>{/each}</select>{/if}
      </section>{#if observationDataset}<StationControls dataset={observationDataset} enabled={stationsVisible} loading={stationLoading} error={stationError} stations={domainStations} domainBounds={stationBounds} {nearbyKm} cluster={stationCluster} ontoggle={toggleStations} onchoose={station => selectStation(station,true)} onretry={() => loadStations()}/>{/if}{#if mobile}{@render overlayStatus()}{/if}</div></ResponsivePanel>{/if}</div>
    {#if loading}<div class="map-message map-loading surface" role="status"><span class="spinner" aria-hidden="true"></span><span class="map-loading-copy">Loading simulation catalogue…</span></div>
    {:else if !variables.length}<div class="map-message empty surface"><Icon name="layers" size={32}/><h2>Simulation data unavailable</h2><p>The model catalogue could not be loaded. Please try again shortly.</p><button class="text-button" onclick={load}>Retry catalogue</button><small>{error}</small></div>
    {:else if error}<div class="map-banner error" role="alert">{error}<button class="text-button" onclick={() => { error = ''; slowFrameId = ''; frameLoading = true; map?.retry(); }}>Retry</button><button class="text-button" onclick={openDiagnostics}>Loading diagnostics</button></div>
    {:else if frameLoading}<div class="map-banner map-loading" role="status"><span class="spinner" aria-hidden="true"></span><span class="map-loading-copy">{#if slowFrameId === selected?.id}Still loading {variable?.label} for {dateLabel(selected!.datetime)}. Waiting for map data…<button class="text-button" onclick={openDiagnostics}>Loading diagnostics</button>{:else}Loading {selected ? dateLabel(selected.datetime) : 'frame'}…{/if}</span></div>
    {:else if stale && !catalogue?.sample_data}<div class="map-banner">Latest model output is over 48 hours old. <button class="text-button" onclick={load}>Refresh</button></div>{/if}
    {#if variable}
      <div class="map-bottom">
      {#if !mobile}{@render overlayStatus()}{/if}
      <div class="legend surface">{#if localScale.range}<div class="legend-scope">Visible area · local scale{localScale.state === 'loading' ? ' · updating…' : ''}</div>{:else if siteMode}<div class="legend-scope">{legendProject ? `${legendProject.name} scale` : 'All projects · common scale'}</div>{/if}<div>{caldasEnabled ? 'SnowCast · ' : ''}{legendVariable?.title} <span>· {variable.unit}</span></div><div class="colour-ramp" style={`background:linear-gradient(90deg,${colors.join(',')})`}></div><div class="legend-labels">{#each [0, .25, .5, .75, 1] as fraction}<span>{formatValue(legendVariable.range[0] + (legendVariable.range[1] - legendVariable.range[0]) * fraction, variable.unit)}{fraction === 1 ? '+' : ''}</span>{/each}</div>{#if displayed?.difference}<div class="difference-key"><span>{legendVariable.palette === 'temperature-difference' ? 'Cooling' : 'Decrease'}</span><span>0</span><span>{legendVariable.palette === 'temperature-difference' ? 'Warming' : 'Increase'}</span></div>{/if}</div>
      <ResponsivePanel {mobile} open={mobilePanel === 'dates'} title="Dates & comparison" onclose={() => closePanel('dates')}>
      <div class="timeline surface">
        <div class="timeline-heading"><div class="map-mode" role="group" aria-label="Map display"><button class:active={mode === 'value'} aria-pressed={mode === 'value'} onclick={() => chooseMode('value')}>Value</button><button class:active={mode === 'difference'} aria-pressed={mode === 'difference'} onclick={() => chooseMode('difference')}>Difference</button></div><span>{displayed?.difference ? `${dateLabel(displayed.difference.from.datetime)} → ${dateLabel(displayed.datetime)} · To − From` : displayed ? (siteMode ? `${dateLabel(displayed.datetime)} · UTC day` : timeLabel(displayed.datetime)) : 'Preparing map'}</span></div>
        {#if hasArchive}<div class="history-controls"><label>History<select aria-label="History range" value={showArchive ? 'all' : 'recent'} onchange={e => chooseHistory(e.currentTarget.value === 'all')}><option value="recent">Recent {catalogue?.window_days || 10} days</option><option value="all">Daily + weekly archive</option></select></label>{#if showArchive}<span>Older dates are weekly snapshots</span>{/if}</div>{/if}
        {#if mode === 'difference'}
          <div class="comparison-row"><label>From<select value={fromIndex} onchange={e => selectFrom(Number(e.currentTarget.value))}>{#each dates as day, index}{#if day.asset}<option value={index}>{timeLabel(day.time)}</option>{/if}{/each}</select></label><button class="outlined swap-dates" onclick={swapDates} aria-label="Swap from and to dates" title="Swap dates">⇄</button><label>To<select value={requestedIndex} onchange={e => select(Number(e.currentTarget.value))}>{#each dates as day, index}{#if day.asset}<option value={index}>{timeLabel(day.time)}</option>{/if}{/each}</select></label></div>
          <p class="comparison-note">To − From · Choose any two available dates in the selected history.</p>
        {:else}
        <div class="playback-row"><button class="play-button" aria-label={playing ? 'Pause animation' : 'Play animation'} onclick={togglePlayback} disabled={available < 2 || !!error}><Icon name={playing ? 'pause' : 'play'} size={22}/></button><div class="step-controls"><button class="icon-button outlined" aria-label="Previous date" onclick={() => step(-1)} disabled={requestedIndex <= firstAvailable}><Icon name="previous" size={15}/></button><button class="icon-button outlined" aria-label="Next date" onclick={() => step(1)} disabled={requestedIndex >= lastAvailable}><Icon name="next" size={15}/></button></div><span class="days-count">{showArchive && hasArchive ? `${available} dates` : `${dates.length} days`}</span>
          <div class="date-track" class:archived={showArchive && hasArchive} role="group" aria-label="Simulation date">{#each dates as day, index}<button class:current={index === displayedIndex && !!displayId} class:pending={frameLoading && index === requestedIndex} class:missing={!day.asset} disabled={!day.asset} aria-pressed={index === displayedIndex} title={day.asset ? timeLabel(day.time) : `${dateLabel(day.time)}: no data`} onclick={() => select(index)}><span class="date-dot"></span><span class="date-text">{(showArchive && hasArchive) || index === 0 || new Date(day.time).getUTCDate() === 1 ? dateLabel(day.time) : new Date(day.time).getUTCDate().toString().padStart(2, '0')}</span></button>{/each}</div>
          <select class="speed" aria-label="Playback speed" bind:value={speed}><option value={0.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option></select><button class:enabled={loop} class="icon-button loop" aria-label="Loop playback" aria-pressed={loop} onclick={() => loop = !loop}><Icon name="loop"/></button>
        </div>
        {/if}
        {#if available < dates.length}<div class="missing-note">{dates.length - available} dates unavailable · gaps are not interpolated</div>{/if}
      </div>
      </ResponsivePanel>
      {#if mobile}<div class="mobile-playback surface" aria-label="Playback controls">
        {#if mode === 'value'}<button class="play-button" aria-label={playing ? 'Pause animation' : 'Play animation'} onclick={togglePlayback} disabled={available < 2 || !!error}><Icon name={playing ? 'pause' : 'play'}/></button><button class="icon-button" aria-label="Previous date" onclick={() => step(-1)} disabled={requestedIndex <= firstAvailable}><Icon name="previous" size={18}/></button>{/if}
        <button class="mobile-date" aria-label="Dates and comparison" aria-haspopup="dialog" onclick={() => openPanel('dates')}><strong>{#if frameLoading}<span class="spinner"></span>{/if}{displayed?.difference ? `${dateLabel(displayed.difference.from.datetime)} → ${dateLabel(displayed.datetime)}` : displayed ? `${dateLabel(displayed.datetime)} · UTC` : 'Loading…'}</strong><span>{mode === 'difference' ? 'Difference · change dates' : 'Dates & comparison'} <Icon name="chevron" size={12}/></span></button>
        {#if mode === 'value'}<button class="icon-button" aria-label="Next date" onclick={() => step(1)} disabled={requestedIndex >= lastAvailable}><Icon name="next" size={18}/></button>{/if}
      </div>{/if}
      </div>
    {/if}
    {#if mobile}<nav class="mobile-dock surface" aria-label="Map controls">
      <button aria-haspopup="dialog" onclick={() => openPanel('places')}><Icon name="pin" size={18}/>Places</button>
      <button aria-label="Choose map layers" aria-haspopup="dialog" aria-describedby={overlayIssue ? 'overlay-warning' : undefined} onclick={() => { openLayers(); stationCluster = []; }}><Icon name="layers" size={18}/>Layers{#if enabledOverlays}<span class:attention={overlayIssue} class="layer-count" aria-hidden="true">{overlayIssue ? '!' : enabledOverlays}</span>{/if}</button>
      <button aria-haspopup="dialog" onclick={() => openPanel('details')}><Icon name="info" size={18}/>{point ? 'Point details' : 'Details'}</button>
    </nav>{#if overlayIssue}<span id="overlay-warning" class="sr-only" role="status">An overlay could not load. Open Layers for details and retry.</span>{/if}{/if}
  </section>

  <ResponsivePanel {mobile} open={mobilePanel === 'details'} title="Location details" onclose={() => closePanel('details')}>
  <aside bind:this={inspector} class="inspector" class:station-selected={!!selectedStation} aria-label="Location details">
    <div class="inspector-heading"><Icon name="pin" size={23}/><h1 tabindex="-1">{selectedStation ? selectedStation.name : point ? 'Selected location' : 'Explore the snowpack'}</h1>{#if point}<button class="icon-button close" aria-label="Clear selected location" onclick={closePoint}><Icon name="close" size={17}/></button>{/if}</div>
    {#if point}<p class="coordinates">{Math.abs(point[1]).toFixed(4)}° {point[1] >= 0 ? 'N' : 'S'}, {Math.abs(point[0]).toFixed(4)}° {point[0] >= 0 ? 'E' : 'W'}</p>{#if !selectedStation || pointProject}<p class="subtle small">Regridded model estimate</p>{/if}
    {:else}<p class="intro">Click the map for model values, or an observation station for historical snow measurements. Find stations in Map layers.</p>{/if}
    {#if siteMode}
      {#if !mobile}{@render projectStatus()}{/if}
      {#if point}
        {#if pointProject}<p class="point-project"><strong>{pointProject.name}</strong> · model values and history</p>
          {#if pointProjects.length > 1}<label class="point-project-choice">Overlapping projects<select aria-label="Project for point history" bind:value={pointProjectId}>{#each pointProjects as project}<option value={project.id}>{project.name}</option>{/each}</select></label>{/if}
        {:else}<p class="point-project">This point is outside the published model domains.</p>{/if}
      {/if}
    {/if}
    {#if !selectedStation || pointProject}<section class="value-section"><div class="eyebrow">{legendVariable?.title || 'Snow water equivalent'}</div><div class="large-value">{querying ? '…' : `${displayed?.difference && currentValue != null && currentValue > 0 ? '+' : ''}${formatValue(currentValue, variable?.unit)}`}<span>{variable?.unit || 'mm'}</span></div>
      {#if displayed?.difference}<p class="subtle selected-time">To − From · {dateLabel(displayed.difference.from.datetime)} → {dateLabel(displayed.datetime)}</p><div class="stats"><div><strong>{formatValue(fromPoint?.value, variable?.unit)} <span>{variable?.unit}</span></strong><span>From · {siteMode && point ? (pointFromTime ? timeLabel(pointFromTime) : 'No model data') : timeLabel(displayed.difference.from.datetime)}</span></div><div><strong>{formatValue(toPoint?.value, variable?.unit)} <span>{variable?.unit}</span></strong><span>To · {siteMode && point ? (pointDisplayTime ? timeLabel(pointDisplayTime) : 'No model data') : timeLabel(displayed.datetime)}</span></div></div>{#if point && !querying && currentValue == null}<p class="subtle small">A valid model value is needed on both dates to calculate a difference.</p>{/if}
      {:else}<p class="subtle selected-time">{displayed ? (siteMode && point ? (pointDisplayTime ? timeLabel(pointDisplayTime) : 'No model data for this date') : siteMode ? `${dateLabel(displayed.datetime)} · UTC day` : timeLabel(displayed.datetime)) : 'Select a simulation'}</p>{#if !selectedStation}<div class="stats"><div><strong>{change == null ? '—' : `${change > 0 ? '+' : ''}${formatValue(change, variable?.unit)} ${variable?.unit}`}</strong><span>Since first frame</span></div><div><strong>{siteMode && point ? pointDates.filter(d => d.asset).length : available} <span>/ {dates.length || 10}</span></strong><span>Dates available</span></div></div>{/if}{/if}</section>{/if}
    {#if selectedStation && stationIndex && observationDataset}{#key observationDatasetId}<StationPanel realtimeDataset={observationDatasets.find(d => d.kind === 'realtime')} dataset={observationDataset} station={selectedStation} index={stationIndex} {variableId} outsideDomain={!pointProject} showModel={!!pointProject && mode === 'value' && !displayed?.difference} model={series} selectedTime={displayed?.datetime || ''} modelLoading={querying} onretrymodel={() => { if (point) query(point, pointDates); }}/>{/key}{:else}<section class="history-section"><div class="section-heading"><h2>History</h2><span>{variable?.label || 'SWE'} · {variable?.unit || 'mm'}</span></div>{#if querying}<div class="chart-empty"><span class="spinner"></span>Reading full-resolution values…</div>{:else if point && series.length}<Trend values={series} selectedTime={displayed?.datetime || ''} unit={variable?.unit || 'mm'} onselect={selectTime}/><p class="subtle small">{mode === 'difference' ? 'Absolute model values. Select a date to change the To date.' : 'Select a date to view it on the map.'}</p>{#if series.some(v => v.error)}<p class="query-error" role="status">Some raster reads failed. Check range requests and CORS. <button class="text-button" onclick={() => point && query(point, pointDates)}>Retry</button></p>{:else if series.every(v => v.value === null)}<p class="subtle small">No model data at this location.</p>{/if}{:else}<div class="chart-empty"><Icon name="pin" size={28}/><span>Select a point to reveal its history.</span></div>{/if}</section>
    {/if}
    {#if caldasEnabled && point}<p class="point-project">Point values and charts show SnowCast. CaLDAS is a visual overlay; its colours use the ECCC legend in Map layers.</p>{/if}
    {#if satellite.enabled && point}
      <section class="satellite-point" aria-label="Satellite observation at selected location">
        <h2>Satellite observation</h2>
        {#if satellitePick?.state === 'ready'}
          <p><strong>{sceneLabel(satellitePick.scene)}</strong> · {timeLabel(satellitePick.scene.datetime)}</p>
          <p>30 m HLS · {satellite.view === 'snow' ? 'Snow false colour' : 'True colour'}</p>
          <a href={`https://planetarycomputer.microsoft.com/api/stac/v1/collections/${satellitePick.scene.collection}/items/${encodeURIComponent(satellitePick.scene.id)}`} target="_blank" rel="noreferrer">Source scene metadata ↗</a>
        {:else if satellitePick?.state === 'zoom'}<p>Zoom in to view satellite observations here.</p>
        {:else if satellitePick?.state === 'error'}<p>Imagery failed here. <button class="text-button" onclick={refreshSatellite}>Retry imagery</button></p>
        {:else if satellitePick?.state === 'empty'}<p>No clear observation here within the selected date window.</p>
        {:else}<p>Loading imagery at this location…</p>{/if}
      </section>
    {/if}
    {#if !mobile}{@render modelSettings()}{/if}
    <div class="inspector-actions"><button class="outlined" disabled={!point || querying || !series.length || !displayed || frameLoading} onclick={download}><Icon name="download" size={17}/>{displayed?.difference ? 'Difference CSV' : selectedStation ? 'Model CSV' : 'Download CSV'}</button><button class="outlined" disabled={!displayed || frameLoading} onclick={share}><Icon name="share" size={17}/>{point ? 'Share location' : 'Share map'}</button></div>
    {#if notice}<p class="notice" role="status">{notice}</p>{/if}
    <div class="inspector-footer"><Icon name="info" size={16}/><div>CHM simulation · Daily output<br/><span>Experimental model output</span>{#if catalogue}<small>Published {timeLabel((pointProject?.catalogue || catalogue).generated_at)}</small>{/if}</div></div>
  </aside>
  </ResponsivePanel>
</main>

<dialog bind:this={dialog} class="dialog"><div class="dialog-heading"><h2>{dialogMode === 'data' ? 'Simulation data' : 'Map diagnostics'}</h2><button class="icon-button" aria-label="Close dialog" onclick={() => dialog.close()}><Icon name="close"/></button></div>
  {#if dialogMode === 'diagnostics'}
    <p>Tile counts distinguish pending work from errors. Settled tiles can include cancelled requests. Take a snapshot while the map is stuck.</p>
    <textarea class="diagnostic-report" aria-label="Map diagnostic report" readonly value={diagnosticText}></textarea>
    <div class="diagnostic-actions"><button class="primary" onclick={refreshDiagnostics}>Refresh snapshot</button><button class="outlined" onclick={copyDiagnostics}>{copiedDiagnostics ? 'Copied' : 'Copy diagnostics'}</button></div>
    <p class="small">These comparisons reload the page. Point queries always retain full raster resolution.</p>
    <ul class="diagnostic-links">
      <li><a href={diagnosticURL('detail', params.get('detail') === 'low' ? 'auto' : 'low')}>{params.get('detail') === 'low' ? 'Restore automatic map detail' : 'Try lower map detail'}</a> — reduces display pixels.</li>
      <li><a href={diagnosticURL('renderer', diagnosticRenderer === 'Canvas' ? 'auto' : 'canvas')}>{diagnosticRenderer === 'Canvas' ? 'Restore automatic renderer' : 'Try compatibility rendering'}</a> — remembers the choice in this browser. Automatic mode can recover with Canvas.</li>
      <li><a href={diagnosticURL('basemap', basemap === 'none' ? 'auto' : 'none')}>{basemap === 'none' ? 'Restore basemap' : 'Try without the basemap'}</a> — isolates the snow data layer.</li>
    </ul>
  {:else}
    <p>Daily, gridded output from the Canadian Hydrological Model. Values are sampled at full raster resolution; map colours use overviews for efficient display.</p>
    <p><a href="./downloads.html">Browse daily GeoTIFF and ASCII downloads →</a></p>
    {#each projects as project}
      {#if siteMode}<h3>{project.name}</h3>{/if}
      <div class="data-list">{#each project.catalogue.variables as v}<div><strong>{v.title}</strong><span>{v.unit} · {v.assets.length} timestamps</span><a href={v.assets.at(-1)?.href} download>Latest map COG <Icon name="download" size={16}/></a></div>{/each}</div>
      <a class="catalogue-link" href={project.url} target="_blank" rel="noreferrer">Open {siteMode ? project.name : 'map data'} catalogue ↗</a>
    {/each}
    <p class="subtle small">The viewer uses the latest available timestamp in each UTC day. Recent missing days are shown as gaps. Older SWE and snow-depth dates are weekly snapshots.</p>

  {/if}
</dialog>

<HelpDialog bind:this={help} onopen={stop} ondiagnostics={openDiagnostics}/>
