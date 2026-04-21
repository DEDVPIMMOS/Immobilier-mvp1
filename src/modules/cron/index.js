module.exports = {
  health: require('./health'),
  ...require('./morning-briefing'),
  ...require('./suivi-proactif'),
  ...require('./calendar-trigger'),
  ...require('./cr-vendeur-hebdo'),
  ...require('./notifications'),
};
