/* Panelin stopaj hesapları: fonların tahmini stopajı (FIFO partileriyle, olmazsa Midas ortalama
   maliyetiyle), Stopaj Kesintileri kartı ve finansal hedefin vergi sonrası oranı. */

import { h, tl, pct, isNum } from '../util.js';
import { fifoLots, fifoStopaj, lotsMatchUnits } from '../tax.js';
import { fifoLotsCloud, syncFifoLots, settings } from '../store.js';
import { assetType, fundStopajRate } from '../asset-groups.js';
import { tile, fundParts } from './tiles.js';
import { toneCard } from './common.js';
import { todayInIstanbul } from './panel-sections.js';

/**
 * Tahmini stopaj (bugün satılsa): aracı kurum gibi "ilk giren ilk çıkar" partileriyle.
 * Partiler Midas işlem geçmişinden çıkarılır (yalnızca PC'de); adetleri Midas'la tutarsa
 * hesaba yazılır ve telefon da aynı partileri kullanır. Tutmazsa (eksik geçmiş) Midas'ın
 * ortalama maliyeti kullanılır. Geçmiş satışların kârı eklenmez: onların stopajı kesildi.
 * Döner: { rows (tutara göre büyükten küçüğe), total }.
 */
export function estimateStopaj(snapshotPositions, txs) {
  const hasMidasHistory = txs.some((tx) => tx.source === 'midas');
  const cloudLots = fifoLotsCloud();
  const lotsToSync = {};
  const stopajRows = [];
  for (const position of snapshotPositions) {
    if (assetType(position.code, position.kind, position.category) !== 'Fon'
      || ['THF', 'TP2'].includes(position.code) || !(position.units > 0) || !isNum(position.marketValueTRY)) continue;
    let lots = null;
    if (hasMidasHistory) {
      const built = fifoLots(txs.filter((tx) => tx.source === 'midas'), position.code).lots;
      if (lotsMatchUnits(built, position.units)) {
        lots = built;
        lotsToSync[position.code] = { units: position.units, lots: built.map((lot) => ({
          date: lot.date, units: Math.round(lot.units * 1e6) / 1e6, unitCost: Math.round(lot.unitCost * 1e6) / 1e6,
        })) };
      }
    } else if (cloudLots?.[position.code] && lotsMatchUnits(cloudLots[position.code].lots, position.units)) {
      lots = cloudLots[position.code].lots;
    }
    const price = position.marketValueTRY / position.units;
    if (lots) {
      const result = fifoStopaj(lots, price, (date) => fundStopajRate(position.code, date, todayInIstanbul()));
      if (result.profit > 0 || result.amount > 0) {
        stopajRows.push({ code: position.code, profit: result.profit, rate: result.rate, reason: result.reason,
          amount: result.amount, method: 'FIFO', lots: lots.length });
      }
      continue;
    }
    const purchasePL = Number.isFinite(position.purchasePLTRY) ? position.purchasePLTRY : position.totalPLTRY;
    if (!(purchasePL > 0)) continue;
    const { rate, reason } = fundStopajRate(position.code, '', todayInIstanbul());
    stopajRows.push({ code: position.code, profit: purchasePL, rate, reason: `${reason} · ortalama maliyetle`, amount: purchasePL * rate, method: 'ortalama' });
  }
  if (hasMidasHistory && Object.keys(lotsToSync).length) syncFifoLots(lotsToSync);
  stopajRows.sort((a, b) => b.amount - a.amount);
  return { rows: stopajRows, total: stopajRows.reduce((sum, row) => sum + row.amount, 0) };
}

/** Stopaj Kesintileri kartı: fon başına kâr, oran ve tahmini stopaj. */
export function stopajCard(stopajRows, stopajEstimate) {
  const stopajContent = stopajRows.length
    ? h('div', { class: 'fund-tiles' }, stopajRows.map((row) => {
      const parts = fundParts(row.code);
      return tile({
        code: row.code, top: parts.issuer || 'Fon', name: parts.name,
        figs: [
          { label: 'Fon kârı', value: tl(row.profit) },
          { label: 'Oran', value: pct(row.rate * 100, 1) },
          { label: 'Stopaj', value: tl(row.amount) },
        ],
        foot: [row.reason],
      });
    }))
    : h('p', { class: 'dim', style: 'margin:0' },
      'Vergili fonlarda kâr oluştuğunda tahmini stopaj burada gösterilir.');
  return toneCard({
    tone: 'violet', icon: '%', title: 'Stopaj Kesintileri',
    sub: 'Hisse yoğun fonlar %0, ≥%51 BIST hisseli fonlar 1 yıl sonra %0, diğerleri %17,5 · portföy değerini etkilemez',
    figure: tl(stopajEstimate), figureSub: 'tahmini toplam',
  }, stopajContent);
}

/**
 * Finansal hedefin vergi sonrası hesabı: bundan sonraki kazancın vergi oranı, varlıkların değerine göre
 * ortalama. Fonlar uzun vadede (1 yıl kuralı dahil) stopaj oranıyla, BIST hissesi ve kripto %0, ABD ETF'leri
 * en düşük gelir vergisi dilimi %15, tahviller kupon stopajı ayarıyla.
 */
export function goalTaxRate(snapshotPositions, bondsNow) {
  let weighted = 0;
  let total = 0;
  for (const position of snapshotPositions) {
    if (['THF', 'TP2'].includes(position.code) || !(position.marketValueTRY > 0)) continue;
    const type = assetType(position.code, position.kind, position.category);
    const usd = position.currency === 'USD' || String(position.kind || '').toUpperCase() === 'US_ETF';
    const rate = type === 'Fon' || (type === 'ETF' && !usd) ? fundStopajRate(position.code, '2000-01-01', todayInIstanbul()).rate
      : type === 'ETF' ? 0.15 : 0;
    weighted += position.marketValueTRY * rate;
    total += position.marketValueTRY;
  }
  if (bondsNow > 0) {
    weighted += bondsNow * (Number(settings().bondCouponTaxPct) || 0) / 100;
    total += bondsNow;
  }
  return total > 0 ? weighted / total * 100 : null;
}
