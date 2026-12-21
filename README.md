# Bassira · بصيرة

**La canne intelligente qui guide, protège et rassure les proches.**

Projet de fin d'études – 5e année Génie Industriel (Maroc, 2026).

Bassira est un module électronique qui se fixe sur une canne blanche standard. Il détecte les obstacles au sol et à hauteur de tête, détecte les chutes et envoie un SOS avec la position GPS aux proches. Une application mobile accompagne la canne :

- **Profil utilisateur** (personne non-voyante) : guidage vocal, station de tram la plus proche de Casablanca, « où suis-je ? », commande vocale, connexion Bluetooth à la canne, bouton SOS.
- **Profil proche** : position en direct sur une carte, alertes SOS, appel direct, station de tram la plus proche de la personne.

## Contenu du dépôt

| Dossier / fichier | Contenu |
| --- | --- |
| `index.html`, `manifest.json`, `sw.js`, icônes | Application Bassira (application web installable, PWA) |
| `canne-esp32/` | Code de la canne (ESP32, Arduino IDE) et montage de simulation Wokwi |
| `cao-catia/` | Macros CATIA V5 qui génèrent les pièces du boîtier |
| `impression-3d/` | Modèle paramétrique OpenSCAD du boîtier |

## Matériel

ESP32 DevKit V1 · 2 × HC-SR04 · MPU6050 · GPS NEO-6M · SIM800L · vibreur · buzzer · bouton SOS · batterie 18650 · TP4056 · MT3608

## Lancer l'application

L'application est publiée avec GitHub Pages. Sur le téléphone : ouvrir l'adresse du site puis « Ajouter à l'écran d'accueil ».

En local : ouvrir le dossier dans VS Code et lancer l'extension *Live Server*.

## Lancer le code de la canne

1. Arduino IDE + carte **esp32 by Espressif** → *ESP32 Dev Module*.
2. Ouvrir `canne-esp32/canne/canne.ino`.
3. `#define SIMULATION 1` pour tester sans GPS ni SIM800L, `0` pour le vrai matériel.

## Limites et perspectives

Application native (Flutter) pour la position en arrière-plan et les notifications, module 4G, serveur sécurisé et conformité à la loi 09-08 (CNDP), services de cartes professionnels.
