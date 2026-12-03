import { requiredEnv } from "./deploymentEnv.js";
import { initializeApp } from "firebase-admin/app";
import { getAuth as firebaseAuth, type Auth } from "firebase-admin/auth";

let initialized = false;

export function initFirebase(): void {
  if (initialized) return;
  initializeApp({
    projectId: requiredEnv("GCP_PROJECT"),
  });
  initialized = true;
}

export function getAuth(): Auth {
  initFirebase();
  return firebaseAuth();
}
