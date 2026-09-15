import { describe, expect, test } from 'bun:test';
import { buildSearchFilter } from './immich';
import { AssetTypeEnum, AssetVisibility } from '../../types';

// These two conditions are the ones that fail silently: drop either and the
// slideshow starts showing archived or trashed photos with no error anywhere.
describe('buildSearchFilter', () => {
  test('pins visibility to timeline (v3 defaults to any visibility)', () => {
    expect(buildSearchFilter({ gte: '2017-01-01T00:00:00.000Z' }).visibility).toEqual({
      eq: AssetVisibility.Timeline,
    });
  });

  test('excludes trashed assets (the filter tree does not do this implicitly)', () => {
    expect(buildSearchFilter({ gte: '2017-01-01T00:00:00.000Z' }).trashedAt).toEqual({ eq: null });
  });

  test('restricts to images and passes the date range through', () => {
    const filter = buildSearchFilter({ gte: 'a', lte: 'b' });
    expect(filter.type).toEqual({ eq: AssetTypeEnum.Image });
    expect(filter.takenAt).toEqual({ gte: 'a', lte: 'b' });
  });
});
