// =====================================================================
//  Canne intelligente – Boîtier électronique (PFE Génie industriel)
//  Modèle paramétrique OpenSCAD – unités : mm
//
//  Utilisation :
//   1. Ouvrir ce fichier dans OpenSCAD (gratuit : openscad.org)
//   2. Choisir la pièce avec la variable "piece" ci-dessous
//   3. F6 (rendu), puis Fichier > Exporter > STL
//
//  Pièces à imprimer :
//   coque ×1, couvercle ×1, nez ×1, berceau ×2, demi_collier ×2
//  Visserie : 4 vis M3×8 (couvercle), 2 vis M3×12 + écrous (nez),
//             4 vis M3×6 (berceaux sur la coque), 4 vis M3×16 (colliers)
// =====================================================================

piece = "assemblage";   // "assemblage", "coque", "couvercle", "nez", "berceau", "demi_collier"

// ---------- Paramètres (les mêmes que dans CATIA) ----------
L         = 130;   // longueur extérieure
l         = 58;    // largeur extérieure
H         = 30;    // hauteur de la coque
ep        = 2;     // épaisseur des parois
r         = 4;     // rayon des arêtes verticales
D_tube    = 13;    // diamètre du tube de la canne : À MESURER
jeu       = 0.3;   // jeu d'impression 3D
angle_bas = 25;    // capteur bas incliné vers le sol
angle_haut = 15;   // capteur haut incliné vers le ciel

ce        = 2.5;   // épaisseur du couvercle
levre_h   = 1.5;   // hauteur de la lèvre du couvercle
levre_ep  = 1.5;   // épaisseur de la lèvre
x_sos     = 25;    // position du bouton SOS depuis l'arrière
x_col     = 25;    // position des colliers depuis chaque extrémité

// Valeurs calculées
Rt = (D_tube + jeu) / 2;   // rayon du logement du tube
z0 = -(Rt + 4);            // axe du tube sous la coque

$fn = 64;

// ---------- Outils ----------
module rbox(x, y, z, rr) {
    hull() for (i = [rr, x - rr]) for (j = [rr, y - rr])
        translate([i, j, 0]) cylinder(r = rr, h = z);
}

function bossages() = [
    [ep + 3.5,     ep + 3.5],
    [L - ep - 3.5, ep + 3.5],
    [ep + 3.5,     l - ep - 3.5],
    [L - ep - 3.5, l - ep - 3.5]
];

// ---------- Pièce 1 : coque inférieure ----------
// Repère : x = 0 face arrière (côté main), x = L face avant (côté capteurs)
module coque() {
    difference() {
        union() {
            difference() {
                rbox(L, l, H, r);
                translate([ep, ep, ep]) rbox(L - 2*ep, l - 2*ep, H, r - ep);
            }
            for (p = bossages())
                translate([p[0], p[1], 0]) cylinder(d = 7, h = H - levre_h - 0.3);
        }
        // trous des vis du couvercle
        for (p = bossages())
            translate([p[0], p[1], H - levre_h - 10.3]) cylinder(d = 2.5, h = 11);
        // face arrière : USB-C (10 × 4) et interrupteur (13 × 9)
        translate([-1, l/2 - 20, ep + 3]) cube([ep + 2, 10, 4]);
        translate([-1, l/2 + 6, 10])      cube([ep + 2, 13, 9]);
        // face avant : passage des fils des capteurs + 2 trous de fixation du nez
        translate([L - ep - 1, l/2 - 15, 10]) cube([ep + 2, 30, 10]);
        for (s = [-1, 1])
            translate([L - ep - 1, l/2 + s*20, H/2]) rotate([0, 90, 0]) cylinder(d = 3.2, h = ep + 2);
        // fond : fixation des berceaux
        for (x = [x_col, L - x_col]) for (s = [-1, 1])
            translate([x, l/2 + s*(Rt + 9), -1]) cylinder(d = 3.2, h = ep + 2);
    }
}

// ---------- Pièce 2 : couvercle ----------
// Modélisé dans le sens d'impression : face extérieure sur le plateau
module couvercle() {
    difference() {
        union() {
            rbox(L, l, ce, r);
            translate([ep + jeu, ep + jeu, ce]) difference() {
                rbox(L - 2*(ep + jeu), l - 2*(ep + jeu), levre_h, r - ep);
                translate([levre_ep, levre_ep, -1])
                    rbox(L - 2*(ep + jeu) - 2*levre_ep, l - 2*(ep + jeu) - 2*levre_ep,
                         levre_h + 2, max(r - ep - levre_ep, 0.5));
            }
        }
        for (p = bossages())
            translate([p[0], p[1], -1]) cylinder(d = 3.4, h = ce + levre_h + 2);
        // bouton SOS + rainure circulaire pour le trouver au toucher
        translate([x_sos, l/2, -1]) cylinder(d = 12.5, h = ce + 2);
        translate([x_sos, l/2, -0.01]) difference() {
            cylinder(d = 20, h = 1);
            translate([0, 0, -1]) cylinder(d = 16, h = 3);
        }
    }
}

// ---------- Pièce 3 : nez (support des 2 capteurs HC-SR04) ----------
// Repère local : x = 0 contre la face avant de la coque, y centré
module cadre(zc, a) {
    // plaque avant qui reçoit les 2 transducteurs
    translate([17, 0, zc]) rotate([0, a, 0]) translate([-1.25, -26, -13]) cube([2.5, 52, 26]);
    // deux joues latérales qui relient la plaque au dos
    for (ys = [-26, 23]) hull() {
        translate([0, ys, zc - 13]) cube([3, 3, 26]);
        translate([17, 0, zc]) rotate([0, a, 0]) translate([-1.25, ys, -13]) cube([2.5, 3, 26]);
    }
}
module trous_transducteurs(zc, a) {
    for (s = [-1, 1])
        translate([17, 0, zc]) rotate([0, a, 0]) translate([0, s*13, 0])
            rotate([0, 90, 0]) cylinder(d = 16.5, h = 10, center = true);
}
module nez() {
    z_bas = 13;    // centre du capteur bas (au-dessus du tube)
    z_haut = 44;   // centre du capteur haut
    difference() {
        union() {
            translate([0, -l/2, -1]) cube([3, l, 59]);   // dos vissé sur la coque
            cadre(z_bas, angle_bas);      // incliné vers le sol
            cadre(z_haut, -angle_haut);   // incliné vers le ciel
        }
        trous_transducteurs(z_bas, angle_bas);
        trous_transducteurs(z_haut, -angle_haut);
        // fixation sur la coque + passage des fils
        for (s = [-1, 1]) translate([-1, s*20, H/2]) rotate([0, 90, 0]) cylinder(d = 3.2, h = 5);
        translate([-1, -15, 10]) cube([5, 30, 10]);
    }
}

// ---------- Pièce 4 : collier (berceau + demi-collier) ----------
// Repère local : axe du tube selon x, en (y = 0, z = z0) ; z = 0 = dessous de la coque
module berceau() {
    difference() {
        translate([-6, -(Rt + 12), z0 + 0.5]) cube([12, 2*(Rt + 12), -(z0 + 0.5)]);
        translate([0, 0, z0]) rotate([0, 90, 0]) cylinder(r = Rt, h = 14, center = true);
        for (s = [-1, 1]) translate([0, s*(Rt + 3), z0]) cylinder(d = 2.5, h = -z0 - 1);  // serrage
        for (s = [-1, 1]) translate([0, s*(Rt + 9), -7]) cylinder(d = 2.5, h = 8);         // fixation coque
    }
}
module demi_collier() {
    difference() {
        translate([-6, -(Rt + 6), z0 - Rt - 3]) cube([12, 2*(Rt + 6), Rt + 2.5]);
        translate([0, 0, z0]) rotate([0, 90, 0]) cylinder(r = Rt, h = 14, center = true);
        for (s = [-1, 1]) translate([0, s*(Rt + 3), z0 - Rt - 4]) cylinder(d = 3.2, h = Rt + 5);
    }
}

// ---------- Assemblage ----------
module assemblage() {
    color("SteelBlue") coque();
    color("LightSteelBlue", 0.6) translate([0, 0, H + ce]) mirror([0, 0, 1]) couvercle();
    color("Orange") translate([L, l/2, 0]) nez();
    for (x = [x_col, L - x_col]) translate([x, l/2, 0]) {
        color("DimGray") berceau();
        color("Gray") demi_collier();
    }
    // tube de la canne (transparent, non imprimé)
    %translate([-60, l/2, z0]) rotate([0, 90, 0]) cylinder(r = D_tube/2, h = L + 140);
}

// ---------- Sélection ----------
if (piece == "assemblage")        assemblage();
else if (piece == "coque")        coque();
else if (piece == "couvercle")    couvercle();
else if (piece == "nez")          rotate([0, -90, 0]) nez();          // dos sur le plateau
else if (piece == "berceau")      rotate([180, 0, 0]) berceau();      // face plate sur le plateau
else if (piece == "demi_collier") translate([0, 0, -(z0 - Rt - 3)]) demi_collier();
