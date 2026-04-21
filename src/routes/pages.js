/**
 * routes/pages.js
 * Routes servant les pages HTML statiques
 */
const express = require('express');
const path = require('path');

const router = express.Router();
const publicDir = path.join(__dirname, '..', '..', 'public');

router.get('/upload', (req, res) => {
  res.sendFile(path.join(publicDir, 'upload.html'));
});

router.get('/job/:id', (req, res) => {
  res.sendFile(path.join(publicDir, 'job.html'));
});

router.get('/dashboard', (req, res) => {
  res.sendFile(path.join(publicDir, 'dashboard.html'));
});

router.get('/dossier-ab', (req, res) => {
  res.sendFile(path.join(publicDir, 'dossier-ab.html'));
});

router.get('/mvp2', (req, res) => {
  res.sendFile(path.join(publicDir, 'dashboard-frontend.html'));
});

router.get('/settings', (req, res) => {
  res.sendFile(path.join(publicDir, 'settings.html'));
});

router.get('/import', (req, res) => {
  res.sendFile(path.join(publicDir, 'import.html'));
});

module.exports = router;
