module.exports = {
  routes: require('./routes'),
  ...require('./client'),
  ...require('./flows'),
  ...require('./scheduler'),
};
