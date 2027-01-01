const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const SNAPSHOT_ID = /^[a-f0-9]{64}$/;

export type VerifiedBackupMarker = {
  markerSnapshotId: string;
  dataSnapshotId: string;
  capturedAt: string;
  verifiedAt: string;
  publishedAt: string;
};

export function planExpiredBackupPairs(
  markers: VerifiedBackupMarker[], availableSnapshotIds: string[], now: number,
) {
  if (!Number.isFinite(now) || markers.length === 0) throw new Error('Retention requires a valid time and verified markers');
  if (availableSnapshotIds.some(id => !SNAPSHOT_ID.test(id))
    || new Set(availableSnapshotIds).size !== availableSnapshotIds.length) {
    throw new Error('Invalid retention snapshot inventory');
  }
  const available = new Set(availableSnapshotIds);
  const markerIds = new Set<string>();
  const entries = markers.map(marker => {
    const captured = Date.parse(marker.capturedAt);
    const verified = Date.parse(marker.verifiedAt);
    const published = Date.parse(marker.publishedAt);
    if (!SNAPSHOT_ID.test(marker.markerSnapshotId) || !SNAPSHOT_ID.test(marker.dataSnapshotId)
      || marker.markerSnapshotId === marker.dataSnapshotId || markerIds.has(marker.markerSnapshotId)
      || !available.has(marker.markerSnapshotId) || !available.has(marker.dataSnapshotId)
      || !Number.isFinite(captured) || !Number.isFinite(verified) || !Number.isFinite(published)
      || captured > verified || verified > published || published > now) {
      throw new Error('Invalid or incomplete retention marker');
    }
    markerIds.add(marker.markerSnapshotId);
    return { ...marker, published };
  });
  if (entries.some(marker => markerIds.has(marker.dataSnapshotId))) {
    throw new Error('Retention marker and data snapshots overlap');
  }
  entries.sort((a, b) => b.published - a.published);
  if (entries.length > 1 && entries[0].published === entries[1].published) {
    throw new Error('Newest retention marker order is ambiguous');
  }
  const retained = entries.filter((entry, index) => index === 0 || entry.published >= now - RETENTION_MS);
  const retainedMarkers = new Set(retained.map(entry => entry.markerSnapshotId));
  const retainedData = new Set(retained.map(entry => entry.dataSnapshotId));
  const expired = entries.filter(entry => !retainedMarkers.has(entry.markerSnapshotId));
  return {
    markerSnapshotIds: expired.map(entry => entry.markerSnapshotId),
    dataSnapshotIds: [...new Set(expired.map(entry => entry.dataSnapshotId))]
      .filter(id => !retainedData.has(id)),
  };
}
