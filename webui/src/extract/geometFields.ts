// Coverage IDs follow GeoMet-Weather WCS GetCapabilities. Units and heights
// follow the matching WMS layer titles. Fetch times separately as runs rotate.
// https://eccc-msc.github.io/open-data/msc-geomet/wcs_en/
export type GeoProduct = 'HRDPS' | 'GDPS' | 'CAPS' | 'HRDPA';
export type GeoField = {
  id: string;   // Exact WCS COVERAGEID
  name: string; // NetCDF variable
  title: string;
  unit: string;
  group: string;
  // Running forecast energy or precipitation, or a fixed one-hour total.
  processing?: 'energy' | 'amount' | 'hourly';
};

const forcing = 'Atmospheric forcing';
const wind = 'Wind';
const profiles = 'Humidity and profiles';
const precipitation = 'Precipitation alternatives';
const states = 'Snow, soil and surface';
const energy = 'Energy balance';

function analysisFields(): GeoField[] {
  const windows = [
    ['6h', '6 h', '6h'],
    ['24h-T06Z', '24 h ending 06 UTC', '24h_06z'],
    ['24h-T12Z', '24 h ending 12 UTC', '24h_12z'],
  ];
  return ['Final', 'Preliminary'].flatMap(stage => windows.map(([suffix, label, name]) => ({
    id: `HRDPA${stage === 'Final' ? '' : '-Prelim'}_2.5km_Precip-Accum${suffix}`,
    name: `precipitation_${name}_${stage.toLowerCase()}`,
    group: 'Precipitation analysis',
    title: `${stage} · ${label}`,
    unit: 'mm',
  })));
}

export function geoFields(product: GeoProduct): GeoField[] {
  if (product === 'HRDPA') return analysisFields();

  const fields: GeoField[] = [];
  const gdps = product === 'GDPS';
  // GDPS and CAPS share field suffixes. Continental HRDPS uses its own codes.
  const prefix = gdps ? 'GDPS_15km_' : 'CAPS_3km_';
  function add(group: string, name: string, title: string, unit: string,
               hrdps: string, shared: string, processing?: GeoField['processing']) {
    const id = product === 'HRDPS' ? 'HRDPS.CONTINENTAL_' + hrdps : prefix + shared;
    fields.push({ id, name, title, unit, group, processing });
  }

  add(forcing, 'air_temperature_2m', 'Air temperature at 2 m', '°C', 'TT', 'AirTemp_2m');
  add(forcing, 'specific_humidity_2m', 'Specific humidity at 2 m', 'kg/kg', 'HU_2m', 'SpecificHumidity_2m');
  add(forcing, 'surface_pressure', 'Surface pressure', 'Pa', 'P0', 'Pressure');
  add(forcing, 'precipitation', 'Total precipitation', 'mm', 'PR', 'Precip-Accum', 'amount');
  add(forcing, 'downward_shortwave', 'Incoming shortwave radiation', 'J/m²', 'N4', 'DownwardShortwaveRadiationFlux-Accum', 'energy');
  add(forcing, 'downward_longwave', 'Incoming longwave radiation', 'J/m²', 'AD', 'DownwardLongwaveRadiationFlux-Accum', 'energy');

  const degrees = gdps ? 'deg true' : '°';
  add(wind, 'wind_speed_10m', 'Wind speed at 10 m', 'm/s', 'WSPD', 'WindSpeed_10m');
  add(wind, 'wind_direction_10m', 'Wind direction at 10 m', degrees, 'WD', 'WindDir_10m');
  add(wind, 'wind_speed_40m', 'Wind speed at 40 m', 'm/s', 'WSPD_40m', 'WindSpeed_40m');
  add(wind, 'wind_direction_40m', 'Wind direction at 40 m', degrees, 'WD_40m', 'WindDir_40m');

  add(profiles, 'relative_humidity_2m', 'Relative humidity at 2 m', '%', 'HR', 'RelativeHumidity_2m');
  add(profiles, 'dew_point_2m', 'Dew point at 2 m', '°C', 'TD', 'DewPoint_2m');
  add(profiles, 'air_temperature_40m', 'Air temperature at 40 m', '°C', 'TT_40m', 'AirTemp_40m');
  add(profiles, 'specific_humidity_40m', 'Specific humidity at 40 m', 'kg/kg', 'HU_40m', 'SpecificHumidity_40m');
  if (!gdps) {
    add(profiles, 'relative_humidity_40m', 'Relative humidity at 40 m', '%', 'HR_40m', 'RelativeHumidity_40m');
    add(profiles, 'dew_point_40m', 'Dew point at 40 m', '°C', 'TD_40m', 'DewPoint_40m');
    add(profiles, 'air_density_40m', 'Air density at 40 m', 'kg/m³', 'M3_40m', 'AirDensity_40m');
  }

  if (product !== 'CAPS') {
    fields.push({
      id: gdps ? 'GDPS_15km_Precip-Accum1h' : 'HRDPS.CONTINENTAL.DIAG_PR_PT1H',
      name: 'precipitation_1h', title: 'Precipitation, 1 h total', unit: 'mm', group: precipitation, processing: 'hourly',
    });
  }
  add(precipitation, 'instant_precipitation_rate', 'Instantaneous precipitation rate', 'kg/(m²s)', 'RT', 'PrecipRate');
  add(precipitation, 'rain', 'Rain', 'mm', 'RN', 'Rain-Accum', 'amount');
  add(precipitation, 'snowfall', 'Snowfall, water equivalent', 'mm', 'SN', 'Snow-Accum', 'amount');
  add(precipitation, 'freezing_rain', 'Freezing rain', 'mm', 'FR', 'FreezingRain-Accum', 'amount');
  add(precipitation, 'ice_pellets', 'Ice pellets', 'mm', 'PE', 'IcePellets-Accum', 'amount');

  if (!gdps) add(states, 'swe', 'Snow water equivalent (SWE)', 'mm', 'SDWE', 'SnowDepthWaterEquivalent');
  add(states, 'snow_depth', 'Snow depth', 'm', 'SD', 'SnowDepth');
  add(states, 'snow_density', 'Snow density', 'kg/m³', 'DN', 'SnowDensity');
  add(states, 'surface_albedo', 'Surface albedo', '%', 'AL', 'Albedo');
  add(states, gdps ? 'radiative_temperature' : 'skin_temperature',
    gdps ? 'Surface radiative temperature' : 'Land surface skin temperature', '°C', 'SKINT', 'RadiativeTemp');
  add(states, 'soil_temperature_0_10cm', 'Soil temperature, 0–10 cm', 'K', 'I0_0-10cm', 'SoilTemp_0-10cm');
  add(states, 'soil_water_0_10cm', 'Soil water content, 0–10 cm', 'm³/m³', 'I1', 'SoilVolumetricWaterContent_0-10cm');
  add(states, 'soil_water_0_1cm', 'Soil water content, 0–1 cm', 'm³/m³', 'I1_0-1cm', 'SoilVolumetricWaterContent_0-1cm');
  add(states, 'soil_ice', 'Surface soil ice content', 'm³/m³', 'I2', 'SoilVolumetricIceContent');

  add(energy, 'sensible_heat_flux', 'Net sensible heat flux', 'W/m²', 'FC', 'SensibleHeatNetFlux');
  add(energy, 'latent_heat_flux', 'Net latent heat flux', 'W/m²', 'FV', 'LatentHeatNetFlux');
  add(energy, 'net_shortwave', 'Net shortwave radiation', 'J/m²', 'AS', 'NetShortwaveRadiationFlux-Accum', 'energy');
  add(energy, 'net_longwave', 'Net longwave radiation', 'J/m²', 'AI', 'NetLongwaveRadiationFlux-Accum', 'energy');
  return fields;
}

type Preset = { id: string; title: string; ids: string[] };

export function geoPresets(product: GeoProduct): Preset[] {
  if (product === 'HRDPA') return [];
  const fields = geoFields(product);
  function preset(id: string, title: string, matches: (field: GeoField) => boolean): Preset {
    return { id, title, ids: fields.filter(matches).map(f => f.id) };
  }
  // Changing the wind height leaves temperature and specific humidity at 2 m.
  function inputs(height: 10 | 40, direction: boolean) {
    const id = (direction ? 'dir' : 'core') + height;
    const title = direction ? `CHM · ${height} m wind + direction` : `LSM · ${height} m wind`;
    return preset(id, title, f => f.group === forcing || f.name === `wind_speed_${height}m` ||
      (direction && f.name === `wind_direction_${height}m`));
  }
  return [
    inputs(10, false), inputs(40, false), inputs(10, true), inputs(40, true),
    preset('wind', 'Wind at 10 and 40 m', f => f.group === wind),
    preset('profile', 'All fields at 40 m', f => f.name.endsWith('_40m')),
    preset('states', 'States and evaluation', f => f.group === states || f.group === energy),
  ];
}
