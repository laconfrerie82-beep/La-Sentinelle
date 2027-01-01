// Style « carte moderne » (composants Discord) utilisable par TOUS les embeds du panel.
// Une config d'embed avec style === 'carte' est transformée en message à composants :
//   bannière → titre + texte (+ petite image) → bandeau (champ « image ») → blocs (champs) → pied de page → boutons
const FLAG_V2 = 32768;

const estCarte = (cfg) => !!cfg && cfg.style === 'carte';
const http = (u) => /^https?:\/\/\S+$/.test(String(u || ''));

function remplacer(str, vars) {
  let s = String(str ?? '');
  for (const [k, v] of Object.entries(vars || {})) s = s.split(`{${k}}`).join(String(v ?? ''));
  return s;
}
const coupe = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// cfg : config d'embed du panel ; vars : variables {…} ; opts.mention : texte de mention (ex. "<@&id>") affiché au-dessus ;
// opts.allowed : allowed_mentions ; opts.boutonsExtra : composants bouton bruts ajoutés après les liens de la config ;
// opts.couleur : couleur imposée (#RRGGBB) ; opts.thumbnailUrl : petite image déjà résolue.
function payload(cfg, vars = {}, opts = {}) {
  const f = (t) => remplacer(t, vars);
  const inner = [];
  const banniere = f(cfg.banniere);
  if (http(banniere)) inner.push({ type: 12, items: [{ media: { url: banniere } }] });

  const texte = [cfg.titre ? `## ${f(cfg.titre)}` : '', f(cfg.description)].filter(Boolean).join('\n');
  let miniature = opts.thumbnailUrl;
  if (miniature === undefined) {
    miniature = cfg.thumbnail === 'avatar' ? vars.avatarUrl : cfg.thumbnail === 'serveur' ? vars.serveurIcon : cfg.thumbnail === 'custom' ? cfg.thumbnailUrl : '';
  }
  if (texte) {
    if (http(miniature)) inner.push({ type: 9, components: [{ type: 10, content: coupe(texte, 1800) }], accessory: { type: 11, media: { url: miniature } } });
    else inner.push({ type: 10, content: coupe(texte, 1800) });
  }
  const bandeau = f(cfg.image);
  if (http(bandeau)) inner.push({ type: 12, items: [{ media: { url: bandeau } }] });

  const blocs = (cfg.champs || []).filter(c => c.actif).slice(0, 25)
    .map(c => [f(c.nom) ? `**${f(c.nom)}**` : '', f(c.valeur)].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
  if (blocs) inner.push({ type: 10, content: coupe(blocs, 1800) });

  const pied = f(cfg.footer);
  if (pied) inner.push({ type: 10, content: `-# ${coupe(pied.replace(/\n/g, ' '), 400)}` });

  const liens = (Array.isArray(cfg.boutons) ? cfg.boutons : []).slice(0, 5)
    .filter(b => b && http(b.url) && String(b.label || '').trim())
    .map(b => ({ type: 2, style: 5, label: String(b.label).slice(0, 80), url: b.url }));
  const boutons = [...liens, ...(opts.boutonsExtra || [])].slice(0, 5);
  if (boutons.length) {
    inner.push({ type: 14, divider: true, spacing: 1 });
    inner.push({ type: 1, components: boutons });
  }
  if (!inner.length) return null;

  const couleur = /^#[0-9a-fA-F]{6}$/.test(opts.couleur || '') ? opts.couleur : (/^#[0-9a-fA-F]{6}$/.test(cfg.couleur || '') ? cfg.couleur : '#5865F2');
  const components = [];
  if (opts.mention) components.push({ type: 10, content: opts.mention });
  components.push({ type: 17, accent_color: parseInt(couleur.slice(1), 16), components: inner });
  return { flags: FLAG_V2, components, allowed_mentions: opts.allowed || { parse: [] } };
}

// Envoi depuis le bot (indépendant de la version de discord.js)
async function envoyer(channel, body) {
  const { Routes } = require('discord.js');
  return channel.client.rest.post(Routes.channelMessages(channel.id), { body });
}

module.exports = { estCarte, payload, envoyer, FLAG_V2 };
