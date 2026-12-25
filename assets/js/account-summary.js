/* Hesabın varlık sınıflarına göre kısa özeti: Atlas düzenindeki dağılım listesi, halka ve renkli bantlar
   bunu kullanır (views/atlas.js). Tasfiyedeki fonlar öbür hesaplarda olduğu gibi katılmaz. */

import { isNum } from './util.js';
import { getMidasAccountSnapshot } from './store.js';
import {
  currentMidasPositions, currentMidasCryptoPositions, addSiteMarketMetrics, groupAssetRows, midasStockAccountValue,
} from './asset-groups.js';
import { bondPositionRows } from './bonds.js';

/**
 * Varlık satırları, tahviller ve nakitten sınıf toplamlarını çıkarır; büyükten küçüğe, tahvil ve nakit sonda.
 * @returns {{ total: number, cash: number, assets: {name: string, value: number}[],
 *   classes: {label: string, value: number, share: number}[] }}
 */
export function summarizeClasses({ rows, bondRows = [], cash = 0 }) {
  const live = rows.filter((row) => !row.frozen && row.marketValueTRY > 0);
  const sum = (list) => list.reduce((total, row) => total + (row.marketValueTRY || 0), 0);
  const free = Math.max(0, Number(cash) || 0);
  const bonds = sum(bondRows);
  const total = sum(live) + bonds + free;
  const classes = [
    ...groupAssetRows(live).map((group) => ({ label: group.label, value: sum(group.rows) })).sort((a, b) => b.value - a.value),
    { label: 'Tahvil', value: bonds },
    { label: 'Nakit', value: free },
  ].filter((item) => item.value > 0.5).map((item) => ({ ...item, share: item.value / total * 100 }));
  const assets = [
    ...live.map((row) => ({ name: row.code, value: row.marketValueTRY })),
    ...bondRows.map((row) => ({ name: row.label || row.code, value: row.marketValueTRY })),
  ].sort((a, b) => b.value - a.value);
  return { total, cash: free, assets, classes };
}

/** Son Midas taramasına göre özet; tarama yoksa ya da bir varlığın değeri hesaplanamıyorsa null. */
export function accountSummary(today) {
  const snapshot = getMidasAccountSnapshot();
  if (snapshot?.positionsSource !== 'midas-visible-v1' || snapshot.positionsCaptured !== true) return null;
  const rows = addSiteMarketMetrics([...(currentMidasPositions() || []), ...(currentMidasCryptoPositions() || [])]);
  if (!rows.length || rows.some((row) => !row.frozen && !isNum(row.marketValueTRY))) return null;
  // Nakit bütün satırlarla hesaplanır: tasfiyedekiler önce çıkarılırsa değerleri nakit sanılır.
  const { cash } = midasStockAccountValue(rows.filter((row) => !row.midasCryptoSnapshot));
  const summary = summarizeClasses({ rows, bondRows: bondPositionRows(today), cash });
  return summary.assets.length ? summary : null;
}
