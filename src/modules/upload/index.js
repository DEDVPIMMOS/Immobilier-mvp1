/**
 * modules/upload/index.js
 * Exporte le router + la fonction generateUploadLink
 */

const router = require('./uploadHandler');
const { generateUploadLink } = require('./uploadHandler');

module.exports = router;
module.exports.generateUploadLink = generateUploadLink;
