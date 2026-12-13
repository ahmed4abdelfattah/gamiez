/**
 * Central Firebase configuration for the Gamiez platform (ألعابنا).
 *
 * Web-app values from Firebase Console (project "village gamez").
 * These are public identifiers, not secrets — they belong in this file.
 * Google sign-in is enabled and ahmed4abdelfattah.github.io is an
 * authorized domain (verified 2026-12-13).
 *
 * Sign-in is MANDATORY for online play (Google sign-in only —
 * no anonymous guests in the client; rules additionally require
 * sign_in_provider === 'google.com').
 */
(function (global) {
  'use strict';

  var BASE_CONFIG = {
    apiKey: 'AIzaSyCmCHdx600kKlvWGoiO_ViH1WmOpnpGeVQ',
    authDomain: 'village-gamez.firebaseapp.com',
    databaseURL: 'https://village-gamez-default-rtdb.firebaseio.com',
    projectId: 'village-gamez',
    storageBucket: 'village-gamez.firebasestorage.app',
    messagingSenderId: '586376350167',
    appId: '1:586376350167:web:929edb64277effb82ea392'
  };

  var override = global.__GAMIEZ_FIREBASE_OVERRIDE__ || {};
  global.GAMIEZ_FIREBASE_CONFIG = Object.assign({}, BASE_CONFIG, override);
})(typeof window !== 'undefined' ? window : globalThis);
