/**
 * Central Firebase Realtime Database configuration for the Gamiez platform.
 *
 * Out-of-the-box static mode:
 *   `databaseURL` points directly to the existing project RTDB so the platform
 *   runs immediately on static hosting (Vercel, GitHub Pages, local HTTP).
 *
 * Hardened production mode (Recommended):
 *   Fill in `apiKey`, `authDomain`, `projectId`, and `appId` from Firebase Console
 *   -> Project Settings -> Your apps (Web app), enable Anonymous Authentication,
 *   and deploy `database.rules.json` via Firebase CLI.
 *   When `apiKey` and `projectId` are present, `GamiezFirebase` automatically signs
 *   every client in via `firebase.auth().signInAnonymously()` and binds
 *   `playerSessionId` to `auth.uid`, activating full server-side RTDB rules enforcement.
 */
(function (global) {
  'use strict';

  var BASE_CONFIG = {
    databaseURL: 'https://village-gamez-default-rtdb.firebaseio.com',
    apiKey: '',
    authDomain: '',
    projectId: '',
    appId: ''
  };

  var override = global.__GAMIEZ_FIREBASE_OVERRIDE__ || {};
  global.GAMIEZ_FIREBASE_CONFIG = Object.assign({}, BASE_CONFIG, override);
})(typeof window !== 'undefined' ? window : globalThis);
