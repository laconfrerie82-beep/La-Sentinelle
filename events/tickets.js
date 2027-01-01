const { Events, ChannelType, PermissionFlagsBits: P, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder } = require('discord.js');
const { getConfig } = require('../utils');
const T = require('../ticketsLib');

const VOIR = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
const proprietaire = (ch) => { const m = String(ch.topic || '').match(/^tkt:(\d+)/); return m ? m[1] : null; };
const ephemere = (content) => ({ content, flags: 64 });

function estStaff(member, t) {
  return member.permissions.has(P.ManageChannels) || (t.rolesStaffIds || []).some(id => member.roles.cache.has(id));
}

async function ouvrir(interaction) {
  const guild = interaction.guild, t = T.lire(getConfig(guild.id));
  if (!t.actif) return interaction.reply(ephemere("🚫 Les tickets sont désactivés pour le moment."));
  const cat = t.categorieId && guild.channels.cache.get(t.categorieId);
  if (!cat || cat.type !== ChannelType.GuildCategory) return interaction.reply(ephemere("⚠️ Les tickets ne sont pas encore configurés : préviens un modérateur."));
  const motif = (t.motifs || []).find(m => m.id === interaction.values[0]);
  if (!motif) return interaction.reply(ephemere('❌ Ce motif n\'existe plus : réessaie.'));

  await interaction.deferReply({ flags: 64 });
  reinitialiserMenu(interaction);
  const deja = guild.channels.cache.filter(c => c.parentId === cat.id && proprietaire(c) === interaction.user.id);
  if (deja.size >= (t.max || 1)) {
    return interaction.editReply(`📌 Tu as déjà un ticket ouvert : <#${deja.first().id}>. Ferme-le avant d'en ouvrir un autre.`);
  }
  const staff = (t.rolesStaffIds || []).filter(id => guild.roles.cache.has(id));
  const nom = `${T.slug(motif.id) || 'ticket'}-${T.slug(interaction.user.username) || interaction.user.id}`.slice(0, 90);
  let salon;
  try {
    salon = await guild.channels.create({
      name: nom, type: ChannelType.GuildText, parent: cat.id,
      topic: `tkt:${interaction.user.id}|${motif.label}`.slice(0, 1000),
      permissionOverwrites: [
        { id: guild.id, deny: [P.ViewChannel] },
        { id: interaction.user.id, allow: VOIR },
        ...staff.map(id => ({ id, allow: [...VOIR, P.ManageMessages] })),
        { id: guild.client.user.id, allow: [...VOIR, P.ManageChannels, P.ManageMessages] },
      ],
      reason: `Ticket de ${interaction.user.tag} : ${motif.label}`,
    });
  } catch (err) {
    console.error('[tickets] création impossible:', err.message);
    return interaction.editReply("❌ Je n'ai pas pu créer le salon. Un administrateur doit me donner les permissions « Gérer les salons » et « Gérer les rôles », et vérifier que ma catégorie de tickets est accessible.");
  }
  const texte = t.message.split('{user}').join(`<@${interaction.user.id}>`).split('{motif}').join(`${motif.emoji || ''} ${motif.label}`.trim()).split('{serveur}').join(guild.name);
  const embed = new EmbedBuilder().setColor('#8A2BE2').setTitle(`🎫 ${motif.emoji || ''} ${motif.label}`.replace('  ', ' ')).setDescription(texte.slice(0, 4000))
    .setFooter({ text: 'Seuls toi et l\'équipe voient ce salon.' });
  const ligne = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('tkt:close').setLabel('Fermer le ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger));
  const ping = t.pingStaff && staff.length ? ' ' + staff.map(id => `<@&${id}>`).join(' ') : '';
  await salon.send({ content: `<@${interaction.user.id}>${ping}`, embeds: [embed], components: [ligne], allowedMentions: { users: [interaction.user.id], roles: t.pingStaff ? staff : [] } });
  await interaction.editReply(`✅ Ton ticket est ouvert : <#${salon.id}>`);
}

// Le menu garde sinon le motif affiché : on ré-affiche le message à l'identique pour pouvoir re-choisir
function reinitialiserMenu(interaction) {
  try {
    const m = interaction.message;
    const v2 = m.flags && m.flags.has && m.flags.has(32768);
    const { Routes } = require('discord.js');
    interaction.client.rest.patch(Routes.channelMessage(m.channelId, m.id), { body: { ...(v2 ? { flags: 32768 } : {}), components: m.components.map(c => c.toJSON()) } }).catch(() => {});
  } catch { /* facultatif */ }
}

async function demanderFermeture(interaction) {
  const t = T.lire(getConfig(interaction.guild.id)), ch = interaction.channel, owner = proprietaire(ch);
  if (!owner) return interaction.reply(ephemere("Ce salon n'est pas un ticket."));
  if (interaction.user.id !== owner && !estStaff(interaction.member, t)) return interaction.reply(ephemere("🚫 Seul l'auteur du ticket ou l'équipe peut le fermer."));
  const ligne = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('tkt:confirm').setLabel('Oui, fermer et supprimer').setEmoji('🔒').setStyle(ButtonStyle.Danger));
  return interaction.reply({ content: 'Fermer ce ticket ? Le salon sera **supprimé** dans quelques secondes.', components: [ligne], flags: 64 });
}

async function transcription(ch) {
  let tous = [], avant;
  for (let i = 0; i < 3; i++) {
    const lot = await ch.messages.fetch({ limit: 100, ...(avant ? { before: avant } : {}) }).catch(() => null);
    if (!lot || !lot.size) break;
    tous = tous.concat([...lot.values()]); avant = lot.last().id;
    if (lot.size < 100) break;
  }
  tous.reverse();
  return tous.map(m => `[${new Date(m.createdTimestamp).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}] ${m.author.tag}: ${m.content || ''}${m.attachments.size ? ' ' + [...m.attachments.values()].map(a => a.url).join(' ') : ''}${m.embeds.length && !m.content ? ' [embed]' : ''}`).join('\n');
}

async function fermer(interaction) {
  const t = T.lire(getConfig(interaction.guild.id)), ch = interaction.channel, owner = proprietaire(ch);
  if (!owner) return interaction.update({ content: "Ce salon n'est pas un ticket.", components: [] });
  if (interaction.user.id !== owner && !estStaff(interaction.member, t)) return interaction.update({ content: '🚫 Action refusée.', components: [] });
  await interaction.update({ content: '🔒 Fermeture en cours…', components: [] });
  const motif = String(ch.topic || '').split('|')[1] || '';
  if (t.salonLogsId) {
    const logs = interaction.guild.channels.cache.get(t.salonLogsId);
    if (logs && logs.send) {
      const e = new EmbedBuilder().setColor('#ED4245').setTitle('🎫 Ticket fermé').addFields(
        { name: 'Auteur', value: `<@${owner}>`, inline: true }, { name: 'Fermé par', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Motif', value: motif || '—', inline: false }, { name: 'Salon', value: `#${ch.name}`, inline: true }).setTimestamp();
      const corps = { embeds: [e], allowedMentions: { parse: [] } };
      if (t.transcript) { try { const txt = await transcription(ch); if (txt) corps.files = [new AttachmentBuilder(Buffer.from(txt, 'utf8'), { name: `${ch.name}.txt` })]; } catch { /* sans transcription */ } }
      await logs.send(corps).catch(() => {});
    }
  }
  await ch.send('🔒 Ticket fermé : ce salon sera supprimé dans 5 secondes.').catch(() => {});
  setTimeout(() => ch.delete(`Ticket fermé par ${interaction.user.tag}`).catch(() => {}), 5000);
}

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction) {
    const id = interaction.customId || '';
    if (!id.startsWith('tkt:') || !interaction.guild) return;
    try {
      if (interaction.isStringSelectMenu() && id === 'tkt:new') return await ouvrir(interaction);
      if (interaction.isButton() && id === 'tkt:close') return await demanderFermeture(interaction);
      if (interaction.isButton() && id === 'tkt:confirm') return await fermer(interaction);
    } catch (err) {
      console.error('[tickets]', err);
      const msg = ephemere('❌ Une erreur est survenue. Préviens un modérateur.');
      try { if (interaction.deferred || interaction.replied) await interaction.editReply(msg.content); else await interaction.reply(msg); } catch { /* rien */ }
    }
  },
};
