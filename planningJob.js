// Tâche de fond : rappels de lives (chaque minute) et mise à jour du message de planning
const planning = require('./planning');

const log = (...a) => console.log('[planning]', ...a);
let timer = null, tour = 0;

async function tick(client) {
  tour++;
  for (const guildId of client.guilds.cache.keys()) {
    try {
      const d = planning.get(guildId);
      if (!d.actif) continue;
      await planning.rappels(guildId);
      if (tour % 10 === 0) await planning.rafraichir(guildId); // le « jour courant » avance : mise à jour régulière
    } catch (err) { log('erreur:', err.message); }
  }
}

function start(client) {
  if (timer) return;
  timer = setInterval(() => tick(client).catch(() => {}), 60 * 1000);
  log('Planning des lives actif');
}
function stop() { clearInterval(timer); timer = null; }

module.exports = { start, stop, tick };
