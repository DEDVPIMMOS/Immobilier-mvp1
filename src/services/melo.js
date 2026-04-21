/**
 * services/melo.js
 * Client API Melo (notif.immo) — annonces immobilières France
 */

const MELO_BASE = 'https://api.notif.immo';

function meloKey() {
  return process.env.MELO_API_KEY;
}

/**
 * Recherche des annonces via l'API Melo
 */
async function searchProperties({ location, propertyType, priceMin, priceMax, surfaceMin, roomsMin, limit } = {}) {
  const key = meloKey();
  if (!key) throw new Error('MELO_API_KEY non configurée');

  const params = new URLSearchParams();
  if (location) params.set('location', location);
  if (propertyType) params.set('propertyType', propertyType);
  if (priceMin) params.set('priceMin', String(priceMin));
  if (priceMax) params.set('priceMax', String(priceMax));
  if (surfaceMin) params.set('surfaceMin', String(surfaceMin));
  if (roomsMin) params.set('roomsMin', String(roomsMin));
  if (limit) params.set('limit', String(limit));

  // Fetch multiple pages to get enough results for client-side filtering
  const allItems = [];
  const pages = Math.ceil((limit || 100) / 10); // 10 items per page from Melo
  for (let page = 1; page <= Math.min(pages, 30); page++) {
    params.set('page', String(page));
    const url = `${MELO_BASE}/documents/properties?${params}`;
    const res = await fetch(url, { headers: { 'X-API-KEY': key } });
    if (!res.ok) break;
    const data = await res.json();
    const items = data['hydra:member'] || [];
    allItems.push(...items);
    if (items.length < 10) break; // no more pages
    if (allItems.length >= (limit || 100) * 3) break; // enough for filtering
  }
  return allItems;
}

/**
 * Mappe une annonce Melo vers un objet bien pour la table biens
 */
function mapMeloToBien(item) {
  const advert = (item.adverts || [])[0] || {};
  const loc = item.location || {};

  const prix = advert.price || null;
  const surface = advert.surface ? Math.round(advert.surface) : null;
  const nbPieces = advert.room || null;
  const nbChambres = advert.bedroom || (nbPieces ? nbPieces - 1 : null);
  const dpe = advert.energy?.category || null;
  const photos = (advert.picturesRemote || advert.pictures || []).filter(Boolean).slice(0, 8);
  const description = advert.description || null;
  const url = advert.url || null;
  const agence = advert.contact?.agency || advert.publisher?.name || null;
  const sourceId = advert.uuid || item['@id'] || url || null;
  const prixM2 = advert.pricePerMeter ? Math.round(advert.pricePerMeter) : (prix && surface ? Math.round(prix / surface) : null);
  const etage = advert.floor != null ? String(advert.floor) : null;
  const title = advert.title || null;

  // Extraire quartier depuis le titre ou la description
  let quartier = null;
  if (title) {
    // Pattern "Paris 16e", "75016", arrondissement
    const arrMatch = title.match(/(?:Paris\s*)?(\d{1,2})\s*[eè](?:me)?/i);
    if (arrMatch) quartier = `Paris ${arrMatch[1]}e`;
    // Pattern quartier connu
    const qMatch = title.match(/(Montmartre|Marais|Bastille|Opéra|Belleville|Passy|Auteuil|Batignolles|Oberkampf|Saint-Germain|Châtelet|République|Nation|Pigalle|Abbesses|Alésia|Denfert|Invalides|Trocadéro|Monceau|Ternes)/i);
    if (qMatch) quartier = qMatch[1];
  }
  if (!quartier && description) {
    const cpMatch = description.match(/75(\d{3})/);
    if (cpMatch) quartier = `Paris ${parseInt(cpMatch[1], 10)}e`;
  }

  // Titre uniforme
  const titreUnif = nbPieces && surface ? `T${nbPieces} · ${quartier || 'Paris'} · ${surface}m²` : (title || 'Bien Paris');

  return {
    titre: titreUnif,
    adresse: title || quartier || 'Paris',
    description,
    prix,
    prix_m2: prixM2,
    surface,
    nb_pieces: nbPieces,
    nb_chambres: nbChambres,
    etage,
    dpe: dpe && dpe !== 'NS' ? dpe : null,
    photos: photos.length ? photos : null,
    url,
    agence_nom: agence,
    source_id: sourceId,
    raw_data: advert,
  };
}

module.exports = { searchProperties, mapMeloToBien };
