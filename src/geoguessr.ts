// GeoGuessr maps for practice: 「市町村学習用マップ」 by Sumomo – one location per municipality, chosen so the
// town's name is visible without moving. One map for the whole country and one per prefecture.
import { db } from './data';

const BASE = 'https://www.geoguessr.com/maps/';
export const GG_ALL = '6545edd73d66362bd13a13e0';
export const GG_PREF: Record<string, string> = {
  '01': '6519399b2d43ddc1297e47e2', '02': '651e63f4995af2e66bc4fec7', '03': '6520ce5a2e28144f3b3baa2c', '04': '6520dd2f671e8187f0f1d953',
  '05': '651f3d8b7f25ad6cf178e482', '06': '6522272ca443c08ff7b30bd4', '07': '652244df27041f285ccf0edd', '08': '65239d23a4575500cd3910b8',
  '09': '6523a79da443c08ff7b5b6af', '10': '652a5b8afb7990a35c307de3', '11': '652ba3fef0786ff797805224', '12': '6534760e0e59ec7141bc46b3',
  '13': '65348a7a316cd55f8d9d301e', '14': '6534aff86b14798f4edb9045', '15': '653dd2169d28e0f997280ff1', '16': '653df61da42c64fa3ee49163',
  '17': '653df9bb9d28e0f99728232b', '18': '653e05f0a42c64fa3ee498d2', '19': '653dcd327160fb6524ff95b5', '20': '653e0d849d28e0f997282d7e',
  '21': '653e363f453adfe0a167fbcc', '22': '65445bda6f102a787ac7ecd0', '23': '6544643dbb271377c93a89cd', '24': '654478c90561a2add6002dc7',
  '25': '65448d7ef34966fe31728ddd', '26': '6544a0a3ce6f8f2c6a59d54a', '27': '6544922d236a96923b5c06ed', '28': '6545b78af601b395307a2122',
  '29': '6545ca553d66362bd139ffae', '30': '6545daf1f74c79f241eb8750', '31': '653cb64c902bfc3f537b66fe', '32': '653cba6d496a610e3d993929',
  '33': '653caff7902bfc3f537b648c', '34': '653ca938120e203435d6a4d8', '35': '653ca2e77948a0c107ae9e5c', '36': '65211838a4575500cd34b5aa',
  '37': '65210eedd03774a38d097538', '38': '6521142a671e8187f0f21675', '39': '65221caa497b06f6d0122948', '40': '652a679dfb7990a35c307de3',
  '41': '652a7ee6ee4f6a8adba78793', '42': '652b4ca5a820a542111d1b53', '43': '652b555c4237c20b390bc058', '44': '652b60b2f0786ff797803fe0',
  '45': '652b8d625775f39d03593069', '46': '652b96010059ce5bba4eb947', '47': '651e485a876a13148c3a9822',
};
/** The same locations merged per region (published by us from Sumomo's files, credited in the description). */
export const GG_REGION: Record<string, string> = {
  東北: '6b0f4dc93f0bc664382b9ffe', 関東: '6b0f4dcaf97932748c982ff7', 中部: '6b0f4dcb736ef55e2b71761b', 近畿: '6b0f4dcb3e69a7c079cd9a0e',
  中国: '6b0f4dcd1713302261c57df8', 四国: '6b0f4d74477f753ace723cd5', '九州・沖縄': '6b0f4dcd510953c4ab309f7a',
};

/** Best map for a set of prefectures: that prefecture, that region, or the whole country. */
export function ggMap(prefs: string[]): { url: string; label: string } {
  if (prefs.length === 1 && GG_PREF[prefs[0]]) return { url: BASE + GG_PREF[prefs[0]], label: db.prefByCode.get(prefs[0])?.name ?? '' };
  const set = new Set(prefs);
  for (const [region, codes] of db.regions) {
    if (codes.length === set.size && codes.every((c) => set.has(c)) && GG_REGION[region]) return { url: BASE + GG_REGION[region], label: region };
  }
  return { url: BASE + GG_ALL, label: '全国' };
}
