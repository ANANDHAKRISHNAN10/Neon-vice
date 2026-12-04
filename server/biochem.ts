import { store } from './db.js';
import type { BioChemCompoundRecord } from './types.js';

async function fetchJsonWithTimeout(url: string, retries = 2): Promise<unknown> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      return res.json();
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
      continue;
    }
    const text = await res.text().catch(() => '');
    throw new Error(`PubChem HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  throw new Error('PubChem lookup retries exhausted');
}

export async function lookupAndCacheCompound(
  rawName: string,
  discoveredBy: string | null,
): Promise<{ profile: BioChemCompoundRecord; fromCache: boolean }> {
  const queryName = rawName.trim();
  const normalizedName = queryName.toLowerCase();

  const cached = await store.getCachedCompound(normalizedName);
  if (cached) {
    return { profile: cached, fromCache: true };
  }

  const encoded = encodeURIComponent(queryName);
  const cidData = (await fetchJsonWithTimeout(
    `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encoded}/cids/JSON`,
  )) as { IdentifierList?: { CID?: number[] } };

  const cid = cidData?.IdentifierList?.CID?.[0];
  if (!cid) {
    throw new Error(`No PubChem CID found for "${queryName}"`);
  }

  const propData = (await fetchJsonWithTimeout(
    `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${cid}/property/MolecularFormula,MolecularWeight,CanonicalSMILES,ConnectivitySMILES,InChIKey,XLogP,TPSA,HBondDonorCount,HBondAcceptorCount,RotatableBondCount,Complexity/JSON`,
  )) as { PropertyTable?: { Properties?: Record<string, unknown>[] } };

  const prop = propData?.PropertyTable?.Properties?.[0];
  if (!prop) {
    throw new Error(`No physicochemical properties returned for CID ${cid}`);
  }

  const mw = Number(prop.MolecularWeight ?? 0);
  const xLogP = Number(prop.XLogP ?? 0);
  const tpsa = Number(prop.TPSA ?? 0);
  const hbd = Number(prop.HBondDonorCount ?? 0);
  const hba = Number(prop.HBondAcceptorCount ?? 0);
  const rotBonds = Number(prop.RotatableBondCount ?? 0);

  let violations = 0;
  if (mw > 500) violations++;
  if (xLogP > 5) violations++;
  if (hbd > 5) violations++;
  if (hba > 10) violations++;

  const profile = await store.upsertCompound({
    cid,
    queryName,
    normalizedName,
    molecularFormula: String(prop.MolecularFormula ?? 'N/A'),
    molecularWeight: mw,
    canonicalSmiles: String(
      prop.CanonicalSMILES ?? prop.ConnectivitySMILES ?? 'N/A',
    ),
    inchiKey: String(prop.InChIKey ?? 'N/A'),
    xLogP,
    tpsa,
    hBondDonorCount: hbd,
    hBondAcceptorCount: hba,
    rotatableBondCount: rotBonds,
    complexity: Number(prop.Complexity ?? 0),
    image2dUrl: `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${cid}/PNG?image_size=300x300`,
    pubchemRecordUrl: `https://pubchem.ncbi.nlm.nih.gov/compound/${cid}`,
    lipinskiViolations: violations,
    lipinskiPass: violations <= 1,
    veberPass: rotBonds <= 10 && tpsa <= 140,
    bbbPermeable: tpsa > 0 && tpsa < 90,
    discoveredBy,
  });

  return { profile, fromCache: false };
}
