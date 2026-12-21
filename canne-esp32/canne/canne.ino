/*
 * Canne intelligente – PFE Génie industriel
 * Carte : ESP32 DevKit V1
 *
 * Fonctions :
 *  - 2 capteurs ultrason (bas = sol, haut = tête) -> vibration de plus en plus rapide
 *  - obstacle en hauteur proche -> bip du buzzer en plus
 *  - bouton SOS : appui long 3 s -> SMS avec lien Google Maps
 *  - détection de chute (MPU6050) -> pré-alerte 10 s (annulable par appui court) -> SMS
 *
 * SIMULATION = 1 : pour Wokwi. Le GPS et le SIM800L sont simulés sur le moniteur série
 *                  (Wokwi ne propose pas ces deux modules).
 * SIMULATION = 0 : pour le vrai matériel (GPS NEO-6M + SIM800L).
 */

#include <Wire.h>

#define SIMULATION 1

#if !SIMULATION
#include <TinyGPSPlus.h>
TinyGPSPlus gps;
HardwareSerial gpsSerial(2);   // GPS : RX2 = GPIO16, TX2 = GPIO17
HardwareSerial simSerial(1);   // SIM800L : RX = GPIO26, TX = GPIO27
#endif

// ---------- Brochage (voir le dossier de conception) ----------
const int TRIG_BAS = 5,  ECHO_BAS = 18;
const int TRIG_HAUT = 23, ECHO_HAUT = 34;
const int PIN_VIBREUR = 25;
const int PIN_BUZZER = 33;
const int PIN_SOS = 32;
const int ADRESSE_MPU = 0x68;

// ---------- Réglages ----------
const char* NUMERO_FAMILLE = "+212600000000";   // à remplacer par le vrai numéro

const float DIST_PROCHE_CM = 50;    // vibration continue
const float DIST_MOYEN_CM  = 100;   // vibration rapide
const float DIST_LOIN_CM   = 200;   // vibration lente
const float DIST_TETE_BIP_CM = 100; // bip si obstacle en hauteur plus proche que ça

const unsigned long APPUI_LONG_MS       = 3000;   // appui pour déclencher le SOS
const unsigned long DELAI_ANNULATION_MS = 10000;  // temps pour annuler une alerte de chute
const unsigned long PERIODE_POSITION_MS = 30000;  // envoi de la position au site

const float SEUIL_CHOC_G     = 2.5;   // choc = accélération totale > 2,5 g
const float SEUIL_IMMOBILE_G = 0.15;  // immobile = accélération proche de 1 g
const unsigned long ATTENTE_APRES_CHOC_MS = 2000;

// ---------- État ----------
enum Etat { NORMAL, PRE_ALERTE_CHUTE };
Etat etat = NORMAL;

float distBas = 999, distHaut = 999;
bool mesureBas = true;
unsigned long derniereMesure = 0;

double latitude = 33.5731, longitude = -7.5898;  // position simulée (Casablanca)
bool positionValide = SIMULATION;

unsigned long debutAppui = 0;
bool boutonEnfonce = false;
bool sosDejaEnvoye = false;

unsigned long instantChoc = 0;
bool chocEnAttente = false;
unsigned long debutPreAlerte = 0;

unsigned long dernierEnvoiPosition = 0;

// =====================================================================
float mesurerDistance(int trig, int echo) {
  digitalWrite(trig, LOW);
  delayMicroseconds(2);
  digitalWrite(trig, HIGH);
  delayMicroseconds(10);
  digitalWrite(trig, LOW);
  unsigned long duree = pulseIn(echo, HIGH, 25000);  // 25 ms ≈ 4 m max
  if (duree == 0) return 999;                         // rien détecté
  return duree * 0.0343 / 2.0;                        // en cm
}

float lireAccelerationG() {
  Wire.beginTransmission(ADRESSE_MPU);
  Wire.write(0x3B);
  Wire.endTransmission(false);
  Wire.requestFrom(ADRESSE_MPU, 6);
  int16_t v[3];
  for (int i = 0; i < 3; i++) {
    uint8_t haut = Wire.read();
    uint8_t bas = Wire.read();
    v[i] = (int16_t)((haut << 8) | bas);
  }
  float ax = v[0] / 16384.0, ay = v[1] / 16384.0, az = v[2] / 16384.0;  // ±2 g
  return sqrt(ax * ax + ay * ay + az * az);
}

String lienMaps() {
  return "https://maps.google.com/?q=" + String(latitude, 6) + "," + String(longitude, 6);
}

// ---------- Communication ----------
void envoyerSMS(const String& texte) {
#if SIMULATION
  Serial.println("----- SMS SIMULE -----");
  Serial.print("A : ");
  Serial.println(NUMERO_FAMILLE);
  Serial.println(texte);
  Serial.println("----------------------");
#else
  simSerial.println("AT+CMGF=1");                 // mode texte
  delay(300);
  simSerial.print("AT+CMGS=\"");
  simSerial.print(NUMERO_FAMILLE);
  simSerial.println("\"");
  delay(300);
  simSerial.print(texte);
  simSerial.write(26);                            // Ctrl+Z = envoyer
  delay(3000);
  Serial.println("SMS envoye");
#endif
}

void envoyerSOS(const char* raison) {
  String texte = String("ALERTE ") + raison + " ! ";
  if (positionValide) {
    texte += "Position : " + lienMaps();
  } else {
    texte += "Position GPS pas encore disponible.";
  }
  envoyerSMS(texte);
  // Signal à l'utilisateur : 3 longues vibrations = alerte partie
  for (int i = 0; i < 3; i++) {
    digitalWrite(PIN_VIBREUR, HIGH);
    delay(400);
    digitalWrite(PIN_VIBREUR, LOW);
    delay(200);
  }
}

void envoyerPosition() {
#if SIMULATION
  Serial.print("Position envoyee au site de suivi : ");
  Serial.print(latitude, 6);
  Serial.print(", ");
  Serial.println(longitude, 6);
#else
  // Étape suivante : envoi vers Firebase par le GPRS du SIM800L.
#endif
}

void lireGPS() {
#if !SIMULATION
  while (gpsSerial.available()) gps.encode(gpsSerial.read());
  if (gps.location.isValid()) {
    latitude = gps.location.lat();
    longitude = gps.location.lng();
    positionValide = true;
  }
#endif
}

// ---------- Alertes obstacle ----------
void gererVibration(float d) {
  if (d < DIST_PROCHE_CM) {
    digitalWrite(PIN_VIBREUR, HIGH);
    return;
  }
  unsigned long periode;
  if (d < DIST_MOYEN_CM) periode = 200;
  else if (d < DIST_LOIN_CM) periode = 600;
  else {
    digitalWrite(PIN_VIBREUR, LOW);
    return;
  }
  digitalWrite(PIN_VIBREUR, (millis() % periode) < periode / 2 ? HIGH : LOW);
}

void gererBuzzerTete() {
  if (distHaut < DIST_TETE_BIP_CM && (millis() % 500) < 100) {
    tone(PIN_BUZZER, 2000);
  } else {
    noTone(PIN_BUZZER);
  }
}

// ---------- Bouton SOS ----------
// Renvoie true si un appui court vient d'être relâché
bool gererBouton() {
  bool enfonce = digitalRead(PIN_SOS) == LOW;
  bool appuiCourt = false;

  if (enfonce && !boutonEnfonce) {
    debutAppui = millis();
    sosDejaEnvoye = false;
  }
  if (enfonce && !sosDejaEnvoye && millis() - debutAppui >= APPUI_LONG_MS) {
    Serial.println("Appui long : SOS manuel");
    envoyerSOS("SOS");
    sosDejaEnvoye = true;
  }
  if (!enfonce && boutonEnfonce && !sosDejaEnvoye && millis() - debutAppui > 50) {
    appuiCourt = true;
  }
  boutonEnfonce = enfonce;
  return appuiCourt;
}

// ---------- Chute ----------
void surveillerChute() {
  float a = lireAccelerationG();
  if (!chocEnAttente && a > SEUIL_CHOC_G) {
    chocEnAttente = true;
    instantChoc = millis();
    Serial.print("Choc detecte : ");
    Serial.print(a, 2);
    Serial.println(" g");
  }
  if (chocEnAttente && millis() - instantChoc > ATTENTE_APRES_CHOC_MS) {
    chocEnAttente = false;
    if (fabs(a - 1.0) < SEUIL_IMMOBILE_G) {
      Serial.println("Immobile apres le choc : pre-alerte (appui court pour annuler)");
      etat = PRE_ALERTE_CHUTE;
      debutPreAlerte = millis();
    } else {
      Serial.println("Mouvement apres le choc : fausse alerte ignoree");
    }
  }
}

// =====================================================================
void setup() {
  Serial.begin(115200);

  pinMode(TRIG_BAS, OUTPUT);
  pinMode(ECHO_BAS, INPUT);
  pinMode(TRIG_HAUT, OUTPUT);
  pinMode(ECHO_HAUT, INPUT);
  pinMode(PIN_VIBREUR, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_SOS, INPUT_PULLUP);

  Wire.begin(21, 22);
  Wire.beginTransmission(ADRESSE_MPU);
  Wire.write(0x6B);  // registre d'alimentation
  Wire.write(0);     // réveille le MPU6050
  Wire.endTransmission();

#if !SIMULATION
  gpsSerial.begin(9600, SERIAL_8N1, 16, 17);
  simSerial.begin(9600, SERIAL_8N1, 26, 27);
#endif

  Serial.println("Canne intelligente prete");
}

void loop() {
  lireGPS();
  bool appuiCourt = gererBouton();

  if (etat == PRE_ALERTE_CHUTE) {
    // Bips + vibration pour prévenir l'utilisateur qu'une alerte va partir
    bool phase = (millis() % 600) < 300;
    digitalWrite(PIN_VIBREUR, phase ? HIGH : LOW);
    if (phase) tone(PIN_BUZZER, 1500); else noTone(PIN_BUZZER);

    if (appuiCourt) {
      Serial.println("Alerte de chute annulee par l'utilisateur");
      etat = NORMAL;
    } else if (millis() - debutPreAlerte >= DELAI_ANNULATION_MS) {
      noTone(PIN_BUZZER);
      envoyerSOS("Chute detectee");
      etat = NORMAL;
    }
    if (etat == NORMAL) {
      noTone(PIN_BUZZER);
      digitalWrite(PIN_VIBREUR, LOW);
    }
    return;
  }

  // Une mesure toutes les 60 ms, en alternant les capteurs (évite les interférences)
  if (millis() - derniereMesure >= 60) {
    derniereMesure = millis();
    if (mesureBas) distBas = mesurerDistance(TRIG_BAS, ECHO_BAS);
    else distHaut = mesurerDistance(TRIG_HAUT, ECHO_HAUT);
    mesureBas = !mesureBas;
    surveillerChute();
  }

  gererVibration(min(distBas, distHaut));
  gererBuzzerTete();

  if (millis() - dernierEnvoiPosition >= PERIODE_POSITION_MS) {
    dernierEnvoiPosition = millis();
    envoyerPosition();
  }
}
