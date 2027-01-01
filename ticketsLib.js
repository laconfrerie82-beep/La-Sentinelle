// Système de tickets : réglages par défaut, menu de choix du motif (partagé bot + panel)
const MOTIFS_DEFAUT = [
  { id: 'montage', emoji: '🎬', label: 'Aide au montage vidéo' },
  { id: 'chaine', emoji: '📺', label: 'Aide à la création de chaîne' },
  { id: 'ia', emoji: '🤖', label: "Aide à l'apprentissage de l'IA" },
  { id: 'musique', emoji: '🎵', label: 'Aide à la création musicale' },
  { id: 'serveur', emoji: '🖥️', label: "Aide à l'ouverture de serveur" },
];
const DEFAUT = {
  actif: false, categorieId: '', rolesStaffIds: [], salonLogsId: '', max: 1, pingStaff: true, transcript: true,
  message: "Bonjour {user} ! Ta demande : **{motif}**.\nExplique-nous ton besoin en détail : un membre de l'équipe va te répondre dès que possible.",
  motifs: MOTIFS_DEFAUT,
};
function lire(cfg) { return { ...DEFAUT, ...((cfg && cfg.tickets) || {}) }; }

function emojiComposant(e) {
  const m = String(e || '').match(/^<(a?):(\w+):(\d+)>$/);
  if (m) return { id: m[3], name: m[2], animated: !!m[1] };
  return e ? { name: String(e).slice(0, 16) } : undefined;
}
// Ligne de composants : menu déroulant des motifs
function menu(t) {
  const options = (t.motifs || []).slice(0, 25).map(m => {
    const o = { label: String(m.label).slice(0, 100), value: String(m.id).slice(0, 100) };
    const em = emojiComposant(m.emoji); if (em) o.emoji = em;
    return o;
  });
  return { type: 1, components: [{ type: 3, custom_id: 'tkt:new', placeholder: '🎫 Choisis le motif de ta demande', min_values: 1, max_values: 1, options }] };
}
const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

module.exports = { MOTIFS_DEFAUT, DEFAUT, lire, menu, slug, emojiComposant };
