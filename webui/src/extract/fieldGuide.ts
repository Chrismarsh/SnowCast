import type { Dataset, Field } from './catalogue';

// The same quantity has different identifiers in WCS, GRIB2 and the climate
// ensembles. Match whole catalogue labels after separating level and statistic.
const air = 'Temperature of the air at the stated level. The ground or snow surface can be warmer or colder.';
const dew = 'Temperature at which the air would become saturated if cooled at constant pressure without changing its moisture content.';
const swe = 'Water stored in the snowpack, expressed as the depth of water it would yield if melted. Each millimetre equals one kilogram of water per square metre.';
const depth = 'Physical thickness of the snow on the ground. Two snowpacks of the same depth can hold different amounts of water.';
const precip = 'Liquid and frozen precipitation combined, expressed as the equivalent amount of liquid water.';
const hourly = 'Total rain and melted equivalent of frozen precipitation over the hour ending at the stated time.';
const rate = 'How quickly precipitation is reaching the surface at that instant. Integrate over time to estimate an amount.';
const snowfall = 'Water supplied by falling snow over the period. The depth of fresh snow also depends on its density.';
const albedo = 'Share of incoming sunlight reflected by the surface. Darker surfaces absorb more of the incoming energy.';
const solar = 'Direct and scattered sunlight reaching the surface, including light that passes through clouds.';
const infrared = 'Thermal infrared radiation emitted towards the surface by the atmosphere and clouds.';
const sensible = 'Heat exchanged between the surface and the air because their temperatures differ.';
const latent = 'Energy exchanged between the surface and air as water evaporates, condenses, sublimates or forms frost.';
const soilWater = 'Fraction of the soil layer’s volume occupied by water. A value of 0.25 m³/m³ means 25% by volume.';
const soilIce = 'Fraction of the total soil volume occupied by ice.';
const skin = 'Temperature of the outermost surface in contact with the air, such as bare soil or the top of a snowpack.';
const radiative = 'Effective surface temperature inferred from the thermal radiation the surface emits.';
const speed = 'Magnitude of the horizontal wind at the stated level. Use a wind height that matches your model input.';
const season = 'Number of days between the start and end of the growing season, estimated from temperature thresholds for this crop group.';

const waveHeight = 'Wave height from trough to crest, approximately the average of the highest third of waves in the indicated group.';
const peakPeriod = 'Time between crests at the frequency with the greatest wave energy in the indicated group.';
const waveDirection = 'Orientation of the indicated waves. Check the product’s direction convention before converting to a travel direction.';
const iceCover = 'Share of the ocean area within a grid cell that is covered by sea ice.';
const seaLevel = 'Elevation of the sea surface relative to the product’s reference level. Use the same vertical reference when comparing heights.';
const windChill = 'Index of how cold the air feels on exposed skin due to heat loss in the wind.';

const terms: Record<string, string> = {
  'air temperature': air,
  'air density': 'Mass of air per unit volume. At the same wind speed, denser air exerts more force on a surface.',
  'relative humidity': 'Water vapour pressure as a percentage of the saturation vapour pressure at the current air temperature.',
  'specific humidity': 'Mass of water vapour divided by the total mass of moist air, including the vapour.',
  'dew point': dew, 'dew point temperature': dew,
  'dew point depression': 'Air temperature minus dew point. A small difference indicates that the air is close to saturation.',
  'surface pressure': 'Pressure exerted by the air column at the local surface elevation. It generally decreases with elevation.',
  'sea level pressure': 'Atmospheric pressure adjusted to sea level so it can be compared across different terrain elevations.',
  'geopotential height': 'Height expressed in terms of gravitational potential energy. On a pressure level it describes the altitude of that pressure surface.',
  'wind speed': speed, 'surface wind speed': speed,
  'wind direction': 'Direction the wind blows from, measured clockwise from north. A wind from the west is 270°.',
  'wind gust': 'A brief peak in wind speed that can exceed the sustained wind.',
  'grid-relative u wind': 'Signed wind speed along the model grid’s x-axis. On a rotated grid this axis may differ from geographic east.',
  'grid-relative v wind': 'Signed wind speed along the model grid’s y-axis. On a rotated grid this axis may differ from geographic north.',
  'wind u component': 'Signed wind speed along the x-axis. Check the file’s wind reference before treating this as eastward flow.',
  'wind v component': 'Signed wind speed along the y-axis. Check the file’s wind reference before treating this as northward flow.',
  'total cloud cover': 'Share of the sky covered by clouds at any height.',
  'precipitation': precip, 'total precipitation': precip, 'accumulated precipitation': precip,
  'precipitation, 1 h total': hourly, 'hourly precipitation': hourly,
  'instantaneous precipitation rate': rate, 'precipitation rate': rate,
  'convective precipitation': 'Precipitation produced by rising air in convective clouds, such as showers and thunderstorms.',
  'rain': 'Precipitation reaching the ground as liquid drops.',
  'snowfall, water equivalent': snowfall, 'snowfall water equivalent': snowfall,
  'freezing rain': 'Liquid drops that freeze on contact with cold surfaces, forming a coating of ice.',
  'ice pellets': 'Small particles of ice that freeze before reaching the ground, often after snow melts and refreezes in the air.',
  'snow water equivalent (swe)': swe, 'snow water equivalent': swe, 'water equivalent of accumulated snow depth': swe,
  'snow depth': depth,
  'snow density': 'Mass of snow per unit volume, including the air spaces between grains. Denser snow holds more water at a given depth.',
  'surface albedo': albedo, 'albedo': albedo,
  'land surface skin temperature': skin, 'skin temperature': skin,
  'surface radiative temperature': radiative, 'radiative temperature': radiative,
  'soil temperature': 'Temperature within the specified soil layer. Deeper layers tend to respond more slowly to changing weather.',
  'soil water content': soilWater, 'volumetric water content of liquid water in soil': soilWater,
  'surface soil ice content': soilIce, 'soil volumetric ice content': soilIce,
  'surface runoff': 'Water from rain or snowmelt that flows over the ground instead of infiltrating the soil.',
  'discharge': 'Volume of water passing a river cross-section per unit time.',
  'incoming shortwave radiation': solar, 'downward shortwave radiation': solar,
  'downward shortwave radiation flux': solar, 'downward shortwave since run start': solar,
  'incoming longwave radiation': infrared, 'downward longwave radiation': infrared,
  'downward longwave radiation flux': infrared, 'downward longwave since run start': infrared,
  'net shortwave radiation': 'Balance between incoming sunlight and the sunlight reflected by the surface.',
  'net longwave radiation': 'Balance between thermal radiation received from the atmosphere and thermal radiation leaving the surface.',
  'net sensible heat flux': sensible, 'sensible heat flux': sensible, 'sensible heat net flux': sensible,
  'net latent heat flux': latent, 'latent heat flux': latent, 'latent heat net flux': latent,
  'sea ice thickness': 'Distance between the upper and lower surfaces of the sea ice.',
  'sea ice concentration': iceCover, 'sea ice fraction': iceCover, 'sea ice area fraction': iceCover,
  'sea ice volume': 'Amount of ice expressed as a volume. Check whether the source normalizes this by grid cell area.',
  'sea ice divergence': 'Rate at which moving ice spreads apart or converges. Positive values indicate spreading.',
  'sea ice shear': 'Deformation caused by adjacent parts of the ice cover sliding past one another.',
  'sea ice volume per unit grid cell area': 'Ice volume divided by the full grid cell area, including open water.',
  'sea surface height': seaLevel, 'sea surface height above geoid': seaLevel,
  'sea surface height relative to geoid': seaLevel, 'sea surface height with respect to the geoid': seaLevel,
  'storm surge': 'Temporary rise or fall in water level caused by wind and changes in atmospheric pressure.',
  'surface water temperature': 'Temperature of the water near the surface, where the ocean exchanges heat with the atmosphere.',
  'sea water temperature': 'Temperature of seawater at the indicated depth and pressure.',
  'water temperature': 'Temperature of the water in the indicated layer.',
  'mixed layer thickness': 'Thickness of the upper ocean layer where mixing keeps water properties relatively uniform.',
  'significant wave height': waveHeight, 'significant height': waveHeight,
  'significant height of combined wind waves and swell': waveHeight, 'significant height of wind waves': waveHeight,
  'wind wave height': 'Vertical distance from trough to crest for waves driven by local winds.',
  'peak period': peakPeriod, 'peak wave period': peakPeriod, 'primary wave period': peakPeriod, 'peak period of wind waves': peakPeriod,
  'mean zero-crossing wave period': 'Average time between successive crossings of the mean water level in the same direction.',
  'peak wave direction': 'Direction associated with the most energetic part of the wave spectrum.',
  'mean direction': waveDirection, 'mean wave direction': 'Average direction across the indicated group of waves, weighted by wave energy.',
  'direction of wind waves': waveDirection, 'wind wave direction': waveDirection, 'primary wave direction': waveDirection,
  'surface precipitation rate': rate,
  'quick response flux': 'Runoff that leaves the land surface rapidly after rain or snowmelt. The accumulation covers the interval shown.',
  '6 h precipitation analysis': 'Estimated total liquid and frozen precipitation in the six hours ending at the valid time, as liquid water equivalent.',
  'downward longwave accumulated radiation flux at the surface': infrared,
  'downward shortwave accumulated radiation flux at the surface': solar,
  'upward longwave radiation flux at the top of atmosphere': 'Thermal energy emitted to space by the Earth and its atmosphere per unit area and time.',
  'runoff': 'Water from precipitation or snowmelt that drains away from the land.',
  'water runoff': 'Total water leaving the land as runoff over the specified interval.',
  'volumetric soil moisture': soilWater,
  'rainfall': 'Amount of liquid precipitation falling as rain over the indicated period.',
  'snow': 'Snow delivered by precipitation during the indicated period. The accumulated snowpack can also change through melting and wind redistribution.',
  'snowfall': 'Amount of snow falling during the indicated period. Check whether the file reports snow depth or water equivalent.',
  'heat index': 'Estimate of how hot it feels when air temperature and humidity are considered together.',
  'wind chill factor': windChill, 'wind chill': windChill,
  'humidex': 'Index combining air temperature and humidity to describe how hot the air feels.',
  'sea water salinity': 'A measure of the amount of dissolved salt in seawater.',
  'sea water potential temperature': 'Temperature seawater would have if moved to the reference pressure without exchanging heat.',
  'minimum temperature': 'The lowest air temperature over the measurement interval.',
  'maximum temperature': 'The highest air temperature over the measurement interval.',
  'mean temperature': 'Air temperature averaged over the measurement interval.',
  'cooling degree days': 'Accumulated differences between daily mean temperatures and a base temperature on days warmer than that base.',
  'heating degree days': 'Accumulated differences between a base temperature and daily mean temperatures on days colder than that base.',
  'cool crop growing season': season, 'warm crop growing season': season, 'overwintering crop growing season': season,
  'days above 1 mm of precipitation': 'Count of wet days using the daily precipitation threshold of 1 mm, including the water equivalent of snowfall.',
  'nights above 20°c': 'Count of warm nights based on the daily minimum air temperature.',
  'days above 30°c': 'Count of hot days based on the daily maximum air temperature.',
  'precipitation–evapotranspiration index': 'Standardized balance of precipitation and potential evapotranspiration over the stated months. Negative values indicate drier conditions than usual.',
};

// A GeoMet API selection describes a collection, which can include several
// quantities with different units. See https://api.weather.gc.ca/collections
function collectionMeaning(id: string): string | undefined {
  switch (id) {
    case 'hydrometric-stations':
      return 'Locations and identifiers of river and lake gauges. Use a station identifier to match the site to its water level or discharge records.';
    case 'hydrometric-daily-mean':
      return 'Average of the water levels or discharges recorded at a station during a day.';
    case 'hydrometric-monthly-mean':
      return 'Average of the daily mean water levels or discharges over the month.';
    case 'hydrometric-annual-statistics':
      return 'The highest and lowest daily averages of water level or discharge in each year. Brief peaks can be smoothed out in a daily average.';
    case 'hydrometric-annual-peaks':
      return 'The highest and lowest instantaneous water levels or discharges recorded during each year. These can capture short flood peaks.';
    case 'hydrometric-realtime':
      return 'Recent gauge readings of water level or discharge. Discharge measures the volume of water passing the gauge per unit time.';
    case 'climate-normals':
      return 'Typical climate conditions calculated from station records over 1981–2010. These provide a baseline for comparing individual years.';
    case 'weather:cansips:100km:hindcast':
      return 'Forecasts run for past dates. Compare them with observations from the same period to assess seasonal forecast skill.';
  }
  if (id.startsWith('weather:rdpa:')) {
    return id.endsWith('p')
      ? 'Preliminary precipitation totals use the observations available shortly after the accumulation period ends.'
      : 'The revised precipitation estimate incorporates gauge readings that arrived after the preliminary analysis.';
  }
  if (id.startsWith('climate:') && id.endsWith(':anomaly')) {
    return 'An anomaly measures how far conditions depart from a reference average for the same time of year. The reference period and units depend on the variable.';
  }
}

// https://weather.gc.ca/saisons/info_prev_proba_e.html
// https://www.ndbc.noaa.gov/faq/wavecalc.shtml
// https://eccc-msc.github.io/open-data/msc-data/reanal_casr/readme_casr-land-datamart_en/
// https://eccc-msc.github.io/open-data/msc-data/nwp_hrdpa/readme_hrdpa_en/
// https://climate-scenarios.canada.ca/?page=cmip6-scenarios
// https://climate-scenarios.canada.ca/?page=spei
// https://climate-scenarios.canada.ca/?page=downscaled-indices-definition
export function fieldMeaning(dataset: Dataset, field: Field): string | undefined {
  if (dataset.provider === 'SnowCast') {
    switch (field.id) {
      case 'swe': return swe;
      case 'snowdepthavg': return depth;
      case 't': return air;
      default: return undefined;
    }
  }
  if (dataset.api) return collectionMeaning(field.id);
  if (dataset.key === 'HRDPA' && /Precip-Accum|APCP-Accum/.test(field.id)) {
    const stage = field.id.includes('Prelim')
      ? 'The preliminary analysis uses observations available soon after the period ends.'
      : 'The final analysis runs later to include observations that arrived after the preliminary analysis.';
    return 'Precipitation over the indicated period ending at the valid time, estimated from gauges, radar and a weather model. ' + stage;
  }

  if (dataset.key === 'CanGRD') {
    if (/^CANGRD\.ANO\.T[MNX]_/.test(field.id)) return 'Difference between this period’s temperature and the corresponding average in the reference period.';
    if (field.id.startsWith('CANGRD.ANO.PR_')) return 'Difference in total precipitation expressed as a percentage of the corresponding reference average.';
    if (field.id.startsWith('CANGRD.TREND.TM_')) return 'Long-term change in mean air temperature estimated across the years shown.';
    if (field.id.startsWith('CANGRD.TREND.PR_')) return 'Long-term change in total precipitation relative to the reference amount.';
  }

  const label = field.name.split(' · ', 1)[0].toLowerCase();
  if (dataset.key === 'CanSIPS' && /probability/i.test(field.name)) {
    const above = field.name.match(/above (\d+)(?:th)? percentile/);
    if (above) return `Chance of exceeding the ${above[1]}th percentile of the reference climate for the same time of year.`;
    if (field.name.includes(' normal')) return 'Chance of falling in the indicated third of the reference climate distribution for this time of year.';
  }
  const threshold = label.match(/^probability of (precipitation|rain|snow|ice pellets|freezing rain) - (\d+)-hour accumulation(?: \(liquid equivalent\))? >= ([\d.]+) mm$/);
  if (threshold) {
    const [, type, hours, mm] = threshold;
    return `Chance that ${type} supplies at least ${mm} mm of liquid water equivalent over ${hours} hours.`;
  }
  const extreme = label.match(/^probability of (.+) - (maximum|minimum) over (\d+)-hour\s*(>=|<=) (.+)$/);
  if (extreme) {
    const [, type, statistic, hours, comparison, value] = extreme;
    return `Chance that the ${hours}-hour ${statistic} for ${type} is ${comparison === '>=' ? 'at least' : 'at most'} ${value.replace('°c', '°C')}.`;
  }

  const stat = dataset.key === 'GEPS' || dataset.key === 'REPS'
    ? label.match(/ \((mean|standard deviation|(\d+)th percentile)\)$/) : null;
  const quantity = (stat ? label.slice(0, stat.index) : label)
    .replace(/ - member \d+$| \((?:\d+ )?hourly forecast\)$/, '')
    .replace(/ - (?:maximum|minimum) over \d+-hour$/, '')
    .replace(/ at \d+(?:\.\d+)? (?:mb|m|m below the surface)$| - [\d.]+ m$/, '')
    .replace(/^geopotential height at surface$/, 'geopotential height')
    .replace(/, 0–(?:1|10) cm$/, '')
    .replace(/(?: - \d+-hour)? accumulation(?: \(liquid equivalent\))?$/, '')
    .replace(/^(rain|ice pellets|freezing rain) water equivalent$/, '$1')
    .replace(/ of (?:first|second) swell(?: partition)?$/, '')
    .replace(/ anomaly$/, '');
  const velocity = quantity.match(/^(sea water|sea ice|ice) (?:velocity \(?([xy])(?: vector\)?)?|([xy]) velocity)$/);
  let definition = Object.hasOwn(terms, quantity) ? terms[quantity] : undefined;
  if (velocity) {
    const axis = (velocity[2] ?? velocity[3]).toUpperCase();
    definition = `Signed component of ${velocity[1] === 'sea water' ? 'ocean current' : 'ice drift'} along the product’s ${axis}-axis. Check the grid orientation before interpreting compass directions.`;
  }
  if (!definition) return;

  const parts = [definition];
  if (field.name.includes(' · probability')) parts.push('This field gives the probability of the indicated event.');
  if (label.includes(' anomaly')) parts.push('The anomaly reports the change relative to the reference period.');
  if (field.name.includes('(liquid equivalent)') || /^(?:rain|ice pellets|freezing rain) water equivalent$/.test(label)) {
    parts.push('The amount is expressed as an equivalent depth of liquid water.');
  }
  if (/(?: · | - )Member \d+$/.test(field.name)) parts.push('This is one simulation from the ensemble.');
  if (stat?.[1] === 'mean') parts.push('This is the average across ensemble members.');
  if (stat?.[1] === 'standard deviation') parts.push('This measures the spread of ensemble members around their mean.');
  const p = dataset.source === 'GeoMet Climate' ? field.name.match(/ · P(\d+)$/)?.[1] : stat?.[2];
  if (p === '0') parts.push('This is the lowest value in the ensemble.');
  else if (p === '100') parts.push('This is the highest value in the ensemble.');
  else if (p === '50') parts.push('P50 is the ensemble median.');
  else if (p) parts.push(`The ${p}th percentile is the value at or below which approximately ${p}% of ensemble members fall.`);
  return parts.join(' ');
}
