/*
 * Bassira – canne intelligente (PFE Génie industriel)
 * Carte : ESP32 DevKit V1 · version 2
 *
 * Fonctions :
 *  - 2 capteurs ultrason (bas = sol, haut = tête) -> vibration de plus en plus rapide, bip si obstacle en hauteur
 *  - bouton SOS : appui long 3 s -> SMS avec lien Google Maps + message Bluetooth "SOS"
 *  - chute (MPU6050) -> pré-alerte 10 s (appui court pour annuler) -> SMS + message Bluetooth "CHUTE"
 *  - NOUVEAU : Bluetooth (BLE) vers l'application Bassira : obstacles, SOS, chute, batterie, recharge
 *  - NOUVEAU : niveau de batterie, détection du câble de charge (1 bip), charge terminée (2 bips)
 *  - NOUVEAU : mise à jour par Wi-Fi (bouton SOS maintenu 5 s au démarrage)
 *
 * Messages Bluetooth envoyés au téléphone (service "Nordic UART") :
 *   OBS:85:BAS   OBS:60:HAUT   SOS   CHUTE   BAT:80   CHG:1   CHG:0   FULL
 *
 * RÉGLAGES DE COMPILATION (Arduino IDE)
 *  - Carte : ESP32 Dev Module
 *  - Outils > Partition Scheme : "Minimal SPIFFS (1.9MB APP with OTA)"
 *    (le Bluetooth + le Wi-Fi ne rentrent pas dans le schéma par défaut)
 *  - Bibliothèque à installer seulement si SIMULATION = 0 : TinyGPSPlus
 *
 * SIMULATION = 1 : GPS, SIM800L et batterie simulés (Wokwi, ou ESP32 seul sur la table).
 * BLE_ACTIF  = 0 : pour Wokwi, qui ne simule pas le Bluetooth. Mettre 1 sur une vraie carte.
 */

#include <Wire.h>

#define SIMULATION       1
#define BLE_ACTIF        1
#define MISE_A_JOUR_WIFI 1

// Numéro de série : DOIT être identique à celui de la carte d'activation de cette canne.
// C'est aussi le nom Bluetooth de la canne.
const char* NUMERO_SERIE = "BSR-2026-0001";
const char* NUMERO_FAMILLE = "+212600000000";   // numéro qui reçoit les SMS d'urgence

#if MISE_A_JOUR_WIFI
#include <WiFi.h>
#include <ArduinoOTA.h>
const char* WIFI_NOM = "NomDuWifi";            // Wi-Fi utilisé pour les mises à jour
const char* WIFI_MDP = "MotDePasseWifi";
const char* OTA_MDP  = "bassira-maj";          // mot de passe demandé par Arduino IDE
#endif

#if !SIMULATION
#include <TinyGPSPlus.h>
TinyGPSPlus gps;
HardwareSerial gpsSerial(2);   // GPS : RX2 = GPIO16, TX2 = GPIO17
HardwareSerial simSerial(1);   // SIM800L : RX = GPIO26, TX = GPIO27
#endif

// ---------- Bluetooth Low Energy ----------
#if BLE_ACTIF
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <esp_arduino_version.h>
#if ESP_ARDUINO_VERSION < ESP_ARDUINO_VERSION_VAL(3, 3, 0)
#include <BLE2902.h>          // descripteur des notifications (ajouté automatiquement depuis la version 3.3)
#define AJOUTER_2902 1
#endif
#define UUID_SERVICE "6e400001-b5a3-f393-e0a9-e50e24dcca9e"   // mêmes UUID que dans l'application
#define UUID_TX      "6e400003-b5a3-f393-e0a9-e50e24dcca9e"
BLECharacteristic* caracTX = nullptr;
volatile bool telephoneConnecte = false;
volatile unsigned long instantConnexion = 0;

class RappelsServeur : public BLEServerCallbacks {
  void onConnect(BLEServer* s) override { telephoneConnecte = true; instantConnexion = millis(); }
  void onDisconnect(BLEServer* s) override { telephoneConnecte = false; BLEDevice::startAdvertising(); }
};
#endif

// ---------- Brochage ----------
const int TRIG_BAS = 5,  ECHO_BAS = 18;
const int TRIG_HAUT = 23, ECHO_HAUT = 34;
const int PIN_VIBREUR = 25;
const int PIN_BUZZER = 33;
const int PIN_SOS = 32;
const int PIN_BATT = 35;       // pont diviseur 100 kΩ / 100 kΩ sur la batterie (tension ÷ 2)
const int PIN_USB = 4;         // pont 10 kΩ / 20 kΩ depuis l'entrée 5 V du TP4056 : HIGH = câble branché
const int ADRESSE_MPU = 0x68;

// ---------- Réglages ----------
const float DIST_PROCHE_CM = 50;      // vibration continue
const float DIST_MOYEN_CM  = 100;     // vibration rapide
const float DIST_LOIN_CM   = 200;     // vibration lente
const float DIST_TETE_BIP_CM = 100;   // bip si obstacle en hauteur plus proche que ça
const float DIST_ANNONCE_CM  = 150;   // obstacle annoncé à la voix par le téléphone en dessous de ça

const unsigned long APPUI_LONG_MS       = 3000;
const unsigned long DELAI_ANNULATION_MS = 10000;
const float SEUIL_CHOC_G     = 2.5;
const float SEUIL_IMMOBILE_G = 0.15;
const unsigned long ATTENTE_APRES_CHOC_MS = 2000;

const float RAPPORT_PONT_BATT = 2.0;  // 100 kΩ / 100 kΩ
const int   SEUIL_BATT_FAIBLE = 15;   // en %, bips d'avertissement sur la canne

// ---------- État ----------
enum Etat { NORMAL, PRE_ALERTE_CHUTE };
Etat etat = NORMAL;

float distBas = 999, distHaut = 999;
bool mesureBas = true;
unsigned long derniereMesure = 0, dernierObsBLE = 0;

double latitude = 33.5731, longitude = -7.5898;
bool positionValide = SIMULATION;

unsigned long debutAppui = 0;
bool boutonEnfonce = false, sosDejaEnvoye = false;
unsigned long instantChoc = 0, debutPreAlerte = 0;
bool chocEnAttente = false;

int batterie = -1;                      // en %
float tensionBatt = 0;
bool usbBranche = false, chargeFinieAnnoncee = false;
unsigned long debutTensionPleine = 0, derniereLectureBatt = 0, dernierEnvoiBatt = 0, dernierBipBatt = 0;
bool battEnvoyeeApresConnexion = false;

// =====================================================================
// OUTILS
// =====================================================================
void bips(int n, int freq = 2000) {
  for (int i = 0; i < n; i++) { tone(PIN_BUZZER, freq); delay(150); noTone(PIN_BUZZER); delay(150); }
}

// Envoie un message texte à l'application (si un téléphone est connecté)
void notifier(const String& msg) {
#if SIMULATION
  Serial.println("BLE -> " + msg);
#endif
#if BLE_ACTIF
  if (!telephoneConnecte || caracTX == nullptr) return;
  caracTX->setValue((uint8_t*)msg.c_str(), msg.length());
  caracTX->notify();
#endif
}

float mesurerDistance(int trig, int echo) {
  digitalWrite(trig, LOW);  delayMicroseconds(2);
  digitalWrite(trig, HIGH); delayMicroseconds(10);
  digitalWrite(trig, LOW);
  unsigned long duree = pulseIn(echo, HIGH, 25000);  // 25 ms ≈ 4 m max
  if (duree == 0) return 999;
  return duree * 0.0343 / 2.0;
}

float lireAccelerationG() {
  Wire.beginTransmission(ADRESSE_MPU);
  Wire.write(0x3B);
  Wire.endTransmission(false);
  Wire.requestFrom(ADRESSE_MPU, 6);
  int16_t v[3];
  for (int i = 0; i < 3; i++) { uint8_t h = Wire.read(), b = Wire.read(); v[i] = (int16_t)((h << 8) | b); }
  float ax = v[0] / 16384.0, ay = v[1] / 16384.0, az = v[2] / 16384.0;
  return sqrt(ax * ax + ay * ay + az * az);
}

String lienMaps() { return "https://maps.google.com/?q=" + String(latitude, 6) + "," + String(longitude, 6); }

// =====================================================================
// BATTERIE ET RECHARGE
// =====================================================================
// Courbe de décharge typique d'une 18650 (tension -> %)
int pourcentage(float v) {
  const float tab[][2] = {{4.20, 100}, {4.10, 90}, {4.00, 80}, {3.90, 65}, {3.80, 50},
                          {3.70, 35}, {3.60, 20}, {3.50, 10}, {3.40, 5}, {3.30, 0}};
  if (v >= tab[0][0]) return 100;
  for (int i = 1; i < 10; i++)
    if (v >= tab[i][0])
      return tab[i][1] + (v - tab[i][0]) / (tab[i - 1][0] - tab[i][0]) * (tab[i - 1][1] - tab[i][1]);
  return 0;
}

float lireTensionBatterie() {
#if SIMULATION
  return 4.0 - (millis() / 60000.0) * 0.005;      // batterie simulée : baisse lente
#else
  uint32_t s = 0;
  for (int i = 0; i < 8; i++) s += analogReadMilliVolts(PIN_BATT);
  return s / 8.0 / 1000.0 * RAPPORT_PONT_BATT;
#endif
}

void gererBatterie() {
  // Câble de charge branché / débranché
  bool usb = digitalRead(PIN_USB) == HIGH;
  if (usb != usbBranche) {
    usbBranche = usb; chargeFinieAnnoncee = false; debutTensionPleine = 0;
    if (usb) { bips(1); notifier("CHG:1"); Serial.println("Charge : cable branche"); }
    else     { notifier("CHG:0");          Serial.println("Charge : cable debranche"); }
  }
  if (millis() - derniereLectureBatt < 2000) return;
  derniereLectureBatt = millis();
  tensionBatt = lireTensionBatterie();
  int pct = pourcentage(tensionBatt);

  // Charge terminée : tension >= 4,15 V pendant 30 s avec le câble branché -> 2 bips
  if (usbBranche && !chargeFinieAnnoncee) {
    if (tensionBatt >= 4.15) {
      if (!debutTensionPleine) debutTensionPleine = millis();
      else if (millis() - debutTensionPleine > 30000) { chargeFinieAnnoncee = true; bips(2); notifier("FULL"); }
    } else debutTensionPleine = 0;
  }
  // Envoi du niveau : 2 s après la connexion du téléphone, puis toutes les 60 s ou si ça change de 5 %
#if BLE_ACTIF
  if (!telephoneConnecte) battEnvoyeeApresConnexion = false;
  bool premier = telephoneConnecte && !battEnvoyeeApresConnexion && millis() - instantConnexion > 2000;
#else
  bool premier = false;
#endif
  if (premier || millis() - dernierEnvoiBatt > 60000 || abs(pct - batterie) >= 5) {
    batterie = pct; dernierEnvoiBatt = millis();
    notifier("BAT:" + String(batterie));
#if BLE_ACTIF
    if (premier) battEnvoyeeApresConnexion = true;
#endif
  }
  // Batterie faible : 3 bips graves toutes les 5 minutes (utile même sans téléphone)
  if (!usbBranche && batterie <= SEUIL_BATT_FAIBLE && millis() - dernierBipBatt > 300000) {
    dernierBipBatt = millis(); bips(3, 800);
  }
}

// =====================================================================
// COMMUNICATION D'URGENCE
// =====================================================================
void envoyerSMS(const String& texte) {
#if SIMULATION
  Serial.println("----- SMS SIMULE -----");
  Serial.print("A : "); Serial.println(NUMERO_FAMILLE);
  Serial.println(texte);
  Serial.println("----------------------");
#else
  simSerial.println("AT+CMGF=1");  delay(300);
  simSerial.print("AT+CMGS=\""); simSerial.print(NUMERO_FAMILLE); simSerial.println("\"");
  delay(300);
  simSerial.print(texte);
  simSerial.write(26);             // Ctrl+Z = envoyer
  delay(3000);
  Serial.println("SMS envoye");
#endif
}

void envoyerSOS(const char* raison, const char* codeBLE) {
  notifier(codeBLE);                                // 1) l'application prévient les proches (rapide)
  String texte = String("ALERTE ") + raison + " (canne " + NUMERO_SERIE + ") ! ";
  texte += positionValide ? "Position : " + lienMaps() : String("Position GPS pas encore disponible.");
  envoyerSMS(texte);                                // 2) SMS, même sans téléphone
  for (int i = 0; i < 3; i++) { digitalWrite(PIN_VIBREUR, HIGH); delay(400); digitalWrite(PIN_VIBREUR, LOW); delay(200); }
}

void lireGPS() {
#if !SIMULATION
  while (gpsSerial.available()) gps.encode(gpsSerial.read());
  if (gps.location.isValid()) { latitude = gps.location.lat(); longitude = gps.location.lng(); positionValide = true; }
#endif
}

// =====================================================================
// OBSTACLES, BOUTON, CHUTE
// =====================================================================
void gererVibration(float d) {
  if (d < DIST_PROCHE_CM) { digitalWrite(PIN_VIBREUR, HIGH); return; }
  unsigned long periode;
  if (d < DIST_MOYEN_CM) periode = 200;
  else if (d < DIST_LOIN_CM) periode = 600;
  else { digitalWrite(PIN_VIBREUR, LOW); return; }
  digitalWrite(PIN_VIBREUR, (millis() % periode) < periode / 2 ? HIGH : LOW);
}

void gererBuzzerTete() {
  if (distHaut < DIST_TETE_BIP_CM && (millis() % 500) < 100) tone(PIN_BUZZER, 2000);
  else noTone(PIN_BUZZER);
}

void annoncerObstacle() {
  float d = min(distBas, distHaut);
  if (d < DIST_ANNONCE_CM && millis() - dernierObsBLE > 1500) {
    dernierObsBLE = millis();
    notifier("OBS:" + String((int)d) + (distHaut < distBas ? ":HAUT" : ":BAS"));
  }
}

// Renvoie true si un appui court vient d'être relâché
bool gererBouton() {
  bool enfonce = digitalRead(PIN_SOS) == LOW, appuiCourt = false;
  if (enfonce && !boutonEnfonce) { debutAppui = millis(); sosDejaEnvoye = false; }
  if (enfonce && !sosDejaEnvoye && millis() - debutAppui >= APPUI_LONG_MS) {
    Serial.println("Appui long : SOS manuel");
    envoyerSOS("SOS", "SOS");
    sosDejaEnvoye = true;
  }
  if (!enfonce && boutonEnfonce && !sosDejaEnvoye && millis() - debutAppui > 50) appuiCourt = true;
  boutonEnfonce = enfonce;
  return appuiCourt;
}

void surveillerChute() {
  float a = lireAccelerationG();
  if (!chocEnAttente && a > SEUIL_CHOC_G) {
    chocEnAttente = true; instantChoc = millis();
    Serial.print("Choc detecte : "); Serial.print(a, 2); Serial.println(" g");
  }
  if (chocEnAttente && millis() - instantChoc > ATTENTE_APRES_CHOC_MS) {
    chocEnAttente = false;
    if (fabs(a - 1.0) < SEUIL_IMMOBILE_G) {
      Serial.println("Immobile apres le choc : pre-alerte (appui court pour annuler)");
      etat = PRE_ALERTE_CHUTE; debutPreAlerte = millis();
    } else Serial.println("Mouvement apres le choc : fausse alerte ignoree");
  }
}

// =====================================================================
// MISE À JOUR PAR WI-FI (bouton SOS maintenu 5 s pendant l'allumage)
// =====================================================================
#if MISE_A_JOUR_WIFI
void modeMiseAJour() {
  Serial.println("Mode mise a jour : connexion au Wi-Fi...");
  bips(3, 2500);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_NOM, WIFI_MDP);
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) delay(250);
  if (WiFi.status() != WL_CONNECTED) { Serial.println("Wi-Fi introuvable"); bips(3, 600); ESP.restart(); }
  ArduinoOTA.setHostname(NUMERO_SERIE);
  ArduinoOTA.setPassword(OTA_MDP);
  ArduinoOTA.onStart([]() { Serial.println("Mise a jour en cours..."); });
  ArduinoOTA.onEnd([]() { Serial.println("Mise a jour terminee"); });
  ArduinoOTA.begin();
  Serial.print("Pret : dans Arduino IDE, choisir le port reseau "); Serial.println(WiFi.localIP());
  t0 = millis();
  while (millis() - t0 < 600000) {                   // 10 minutes maximum
    ArduinoOTA.handle();
    if ((millis() / 5000) % 2 == 0 && millis() % 5000 < 20) bips(1, 2500);
    delay(10);
  }
  ESP.restart();
}
#endif

// =====================================================================
void setup() {
  Serial.begin(115200);
  pinMode(TRIG_BAS, OUTPUT);  pinMode(ECHO_BAS, INPUT);
  pinMode(TRIG_HAUT, OUTPUT); pinMode(ECHO_HAUT, INPUT);
  pinMode(PIN_VIBREUR, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_SOS, INPUT_PULLUP);
  pinMode(PIN_USB, SIMULATION ? INPUT_PULLDOWN : INPUT);

#if MISE_A_JOUR_WIFI
  // Bouton maintenu au démarrage pendant 5 s -> mode mise à jour
  if (digitalRead(PIN_SOS) == LOW) {
    unsigned long t0 = millis();
    while (digitalRead(PIN_SOS) == LOW && millis() - t0 < 5000) delay(20);
    if (millis() - t0 >= 5000) modeMiseAJour();
  }
#endif

  Wire.begin(21, 22);
  Wire.beginTransmission(ADRESSE_MPU);
  Wire.write(0x6B); Wire.write(0);   // réveille le MPU6050
  Wire.endTransmission();

#if !SIMULATION
  gpsSerial.begin(9600, SERIAL_8N1, 16, 17);
  simSerial.begin(9600, SERIAL_8N1, 26, 27);
#endif

#if BLE_ACTIF
  BLEDevice::init(NUMERO_SERIE);                     // nom Bluetooth = numéro de série
  BLEServer* serveur = BLEDevice::createServer();
  serveur->setCallbacks(new RappelsServeur());
  BLEService* service = serveur->createService(UUID_SERVICE);
  caracTX = service->createCharacteristic(UUID_TX, BLECharacteristic::PROPERTY_NOTIFY | BLECharacteristic::PROPERTY_READ);
#ifdef AJOUTER_2902
  caracTX->addDescriptor(new BLE2902());
#endif
  service->start();
  BLEDevice::getAdvertising()->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.print("Bluetooth actif, nom : "); Serial.println(NUMERO_SERIE);
#endif

  usbBranche = digitalRead(PIN_USB) == HIGH;
  bips(1, 1500);                                     // canne allumée
  Serial.println("Bassira prete");
}

void loop() {
  lireGPS();
  gererBatterie();
  bool appuiCourt = gererBouton();

  if (etat == PRE_ALERTE_CHUTE) {
    bool phase = (millis() % 600) < 300;             // bips + vibration : une alerte va partir
    digitalWrite(PIN_VIBREUR, phase ? HIGH : LOW);
    if (phase) tone(PIN_BUZZER, 1500); else noTone(PIN_BUZZER);
    if (appuiCourt) {
      Serial.println("Alerte de chute annulee par l'utilisateur");
      etat = NORMAL;
    } else if (millis() - debutPreAlerte >= DELAI_ANNULATION_MS) {
      noTone(PIN_BUZZER);
      envoyerSOS("Chute detectee", "CHUTE");
      etat = NORMAL;
    }
    if (etat == NORMAL) { noTone(PIN_BUZZER); digitalWrite(PIN_VIBREUR, LOW); }
    return;
  }

  // Une mesure toutes les 60 ms, en alternant les capteurs (évite les interférences)
  if (millis() - derniereMesure >= 60) {
    derniereMesure = millis();
    if (mesureBas) distBas = mesurerDistance(TRIG_BAS, ECHO_BAS);
    else distHaut = mesurerDistance(TRIG_HAUT, ECHO_HAUT);
    mesureBas = !mesureBas;
    surveillerChute();
    annoncerObstacle();
  }
  gererVibration(min(distBas, distHaut));
  gererBuzzerTete();
}
