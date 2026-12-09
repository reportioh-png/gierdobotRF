const R = 6371.0;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const mod = (a, n) => ((a % n) + n) % n;

function haversine(la1, lo1, la2, lo2) {
  const p1 = rad(la1);
  const p2 = rad(la2);
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(rad(lo2 - lo1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Arah (0-360) dari titik 1 ke titik 2
function bearing(la1, lo1, la2, lo2) {
  const p1 = rad(la1);
  const p2 = rad(la2);
  const dl = rad(lo2 - lo1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return mod(deg(Math.atan2(y, x)), 360);
}

// Selisih terkecil antar dua sudut (0-180)
function bedaSudut(a, b) {
  return Math.abs(mod(a - b + 180, 360) - 180);
}

// Titik dari (lat, lon) ke arah brg sejauh jarakKm -> [lat, lon]
function titikBaru(lat, lon, brg, jarakKm) {
  const b = rad(brg);
  const p1 = rad(lat);
  const l1 = rad(lon);
  const d = jarakKm / R;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [deg(p2), mod(deg(l2) + 540, 360) - 180];
}

// Poligon kipas: site -> busur -> site
function buatKipas(lat, lon, az, radius, bw, n = 16) {
  const a0 = az - bw / 2;
  const pts = [[lat, lon]];
  for (let i = 0; i <= n; i++) pts.push(titikBaru(lat, lon, a0 + (bw * i) / n, radius));
  pts.push([lat, lon]);
  return pts;
}

// Garis lingkaran radius `radius` km di sekitar (lat, lon), tertutup
function buatLingkaran(lat, lon, radius, n = 72) {
  const pts = [];
  for (let i = 0; i <= n; i++) pts.push(titikBaru(lat, lon, (360 * i) / n, radius));
  return pts;
}

module.exports = { haversine, bearing, bedaSudut, titikBaru, buatKipas, buatLingkaran, rad };
