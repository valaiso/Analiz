/* Sunucunun her gece aldığı portföy yedekleri (supabase/daily-backup.sql). Site yedekleri yalnızca okur;
   geri yükleme, indirilen dosyanın Ayarlar → Yedekten Yükle ile yüklenmesidir.
   Supabase istemcisi dışarıdan verilir; testler bu dosyayı istemci olmadan çağırır. */

/** Yedek alınmış günler, yeniden eskiye. Tablo henüz kurulmamışsa ya da okunamıyorsa null. */
export async function listCloudBackups(client) {
  const { data, error } = await client.from('portfolio_state_backup').select('day').order('day', { ascending: false }).limit(120);
  return error || !Array.isArray(data) ? null : data.map((row) => row.day);
}

/**
 * Hesaptaki durumu "Yedekten Yükle"nin okuduğu dosya biçimine çevirir. Midas işlemleri hesapta sade kopya
 * olarak durur; dosyaya işlem kaydı olarak yazılır ki geri yüklenince bu tarayıcıya da dönsün.
 */
export function backupFile(state, day) {
  const midasTx = (Array.isArray(state?.midasTxCloud) ? state.midasTxCloud : []).map((tx, index) => ({
    id: `midas-yedek-${day}-${index}`, profile: state.activeProfile || 'ana', source: 'midas', sourceId: '',
    date: tx.date, time: tx.time || '', code: tx.code, type: tx.type === 'SAT' ? 'SAT' : 'AL',
    units: tx.units, price: tx.price, currency: tx.currency || '', fee: Number(tx.fee) || 0, withholdingTax: 0,
    note: 'Midas aktarımı',
  }));
  return JSON.stringify({ ...state, ...(midasTx.length ? { midasTx } : {}), exportedAt: day }, null, 2);
}

/** Bir günün yedeğini dosya metni olarak getirir. */
export async function loadCloudBackup(client, day) {
  const { data, error } = await client.from('portfolio_state_backup').select('state_json').eq('day', day).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.state_json) throw new Error('Bu günün yedeği bulunamadı.');
  return backupFile(data.state_json, day);
}
