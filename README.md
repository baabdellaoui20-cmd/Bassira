# Bassira · بصيرة

Canne intelligente pour personnes non voyantes, avec son application de guidage et de suivi.
Projet de fin d'études, Génie Industriel.

**Application :** https://baabdellaoui20-cmd.github.io/Bassira/
**Console d'administration (équipe) :** https://baabdellaoui20-cmd.github.io/Bassira/admin.html

## Contenu du dépôt

| Dossier / fichier | Rôle |
|---|---|
| `index.html`, `app.js`, `i18n.js`, `backend.js` | Application (français, anglais, arabe) |
| `sw.js`, `manifest.json`, icônes | Installation sur l'écran d'accueil, ouverture hors ligne |
| `admin.html` | Console de l'équipe : fabrication des numéros de série, cartes d'activation, blocage, réinitialisation |
| `regles-firebase.json` | Règles de sécurité de la base de données |
| `canne-esp32/canne_v2/` | Code de la canne (ESP32) : obstacles, chute, SOS, Bluetooth, batterie, mise à jour Wi-Fi |
| `cao-catia/` | Macros CATIA du boîtier |
| `impression-3d/` | Modèle OpenSCAD du boîtier |
| `docs/` | Cartes d'activation de démonstration |

## Fonctionnement

- **Activation :** chaque canne a un numéro de série et un code d'activation secret, imprimés sur une carte dans la boîte. L'acheteur les saisit au premier lancement et crée son compte. Le code ne sert qu'une fois.
- **Proches :** l'utilisateur crée un code d'invitation (valable 48 h, une seule fois) dans les Réglages. Il peut retirer un proche à tout moment.
- **Sécurité :** la position et les alertes ne sont lisibles que par le propriétaire de la canne et ses proches invités. Le contrôle est fait par Firebase, côté serveur.
- **Mode démo :** tant que Firebase n'est pas configuré, tout fonctionne sur le téléphone, sans internet pour les données. Cartes d'essai : `BSR-DEMO-0001` à `BSR-DEMO-0005` (voir `docs/`).

## Mise en service de Firebase (une seule fois, environ 15 minutes)

1. Sur https://console.firebase.google.com, créer un projet `bassira` (Google Analytics : inutile).
2. **Authentication** → Commencer → Mode de connexion → activer **Adresse e-mail/Mot de passe**.
3. **Realtime Database** → Créer une base → emplacement **Belgique (europe-west1)** → démarrer en **mode verrouillé**.
4. Onglet **Règles** de la base → coller le contenu de `regles-firebase.json` → **Publier**.
5. ⚙ **Paramètres du projet** → Général → Vos applications → icône **Web** `</>` → nom `Bassira` → copier `apiKey`.
6. Dans `backend.js`, remplir :
   ```js
   const FIREBASE = {
     apiKey: 'la clé copiée',
     dbUrl: 'https://bassira-default-rtdb.europe-west1.firebasedatabase.app'
   };
   ```
   et le numéro du service client dans `SUPPORT`.
7. Envoyer les fichiers sur GitHub.
8. **Compte administrateur :** Authentication → Utilisateurs → **Ajouter un utilisateur** : e-mail `admin@bassira.app` et un mot de passe. Copier son **UID**. Dans Realtime Database, ajouter le nœud `admins` → `UID` = `true`. Se connecter ensuite à `admin.html` avec l'identifiant `admin`.
9. Dans `admin.html` : **Générer** des cannes, puis **Imprimer les cartes**.

> La clé `apiKey` de Firebase n'est pas un secret : elle identifie le projet. La protection vient des règles de sécurité de l'étape 4.

## Code de la canne (ESP32)

- Arduino IDE → carte **ESP32 Dev Module** → **Outils > Partition Scheme > Minimal SPIFFS (1.9MB APP with OTA)**.
- Dans `canne_v2.ino`, mettre le **numéro de série** de la canne (identique à sa carte d'activation) et le numéro qui reçoit les SMS.
- `SIMULATION 1` : GPS, SIM800L et batterie simulés (pour tester avec l'ESP32 seul). `BLE_ACTIF 0` pour Wokwi, qui ne simule pas le Bluetooth.
- **Mise à jour par Wi-Fi :** maintenir le bouton SOS 5 s en allumant la canne (3 bips aigus), puis choisir le port réseau dans Arduino IDE.

### Nouveaux branchements (version 2)

| Signal | Branchement |
|---|---|
| Niveau de batterie | Batterie + → 100 kΩ → **GPIO 35** → 100 kΩ → GND |
| Câble de charge branché | Entrée 5 V du TP4056 (IN+) → 10 kΩ → **GPIO 4** → 20 kΩ → GND |
| Prise de charge | Module **TP4056 USB-C**, accessible par l'ouverture USB-C de la coque |
