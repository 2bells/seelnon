// Generates a realistic white-backdrop studio JPEG test image on demand
// (ceramic vessel + botanical stems + faint studio shadow & subtle JPEG artifacts)
// so users can immediately evaluate Magic Wand, CC FX guides, and Defringe.

export function createSampleJpegBlob() {
  return new Promise((resolve) => {
    const w = 1280;
    const h = 960;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');

    // Slightly uneven off-white seamless studio sweep (like a real JPEG photo!)
    const bg = ctx.createRadialGradient(w * 0.48, h * 0.36, 90, w * 0.5, h * 0.5, w * 0.75);
    bg.addColorStop(0, '#fdfdfd');
    bg.addColorStop(0.55, '#f4f4f1');
    bg.addColorStop(1, '#e8e9e4');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Soft studio floor shadow
    ctx.save();
    const sh = ctx.createRadialGradient(w * 0.53, h * 0.80, 20, w * 0.53, h * 0.80, 220);
    sh.addColorStop(0, 'rgba(65, 62, 58, 0.24)');
    sh.addColorStop(0.55, 'rgba(85, 82, 76, 0.08)');
    sh.addColorStop(1, 'rgba(235, 235, 232, 0)');
    ctx.scale(1, 0.28);
    ctx.fillStyle = sh;
    ctx.beginPath();
    ctx.arc(w * 0.53, (h * 0.80) / 0.28, 220, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Fine botanical stems branching out (tests anti-aliased thin edges & enclosed loops!)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const drawBranch = (x0, y0, x1, y1, x2, y2, width, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(x1, y1, x2, y2);
      ctx.stroke();
    };

    const drawLeaf = (cx, cy, rx, ry, angle, dark, light) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      const lg = ctx.createLinearGradient(-rx, -ry, rx, ry);
      lg.addColorStop(0, light);
      lg.addColorStop(1, dark);
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(25, 48, 36, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-rx * 0.85, 0);
      ctx.lineTo(rx * 0.85, 0);
      ctx.stroke();
      ctx.restore();
    };

    drawBranch(625, 420, 560, 290, 455, 165, 6, '#365140');
    drawBranch(645, 420, 720, 280, 815, 145, 6, '#3d5c48');
    drawBranch(635, 420, 625, 250, 600, 120, 5, '#476852');
    // Curved loop stem leaving an enclosed white island inside
    ctx.strokeStyle = '#3c5746';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(640, 420);
    ctx.bezierCurveTo(790, 340, 835, 240, 710, 225);
    ctx.bezierCurveTo(640, 218, 635, 310, 640, 420);
    ctx.stroke();

    drawLeaf(495, 215, 48, 19, -0.8, '#2d5141', '#69997c');
    drawLeaf(435, 155, 42, 16, -0.45, '#2b4d3e', '#5e9072');
    drawLeaf(555, 255, 44, 17, 0.4, '#365e4b', '#74a688');
    drawLeaf(590, 150, 46, 17, -1.2, '#2d5242', '#6e9f81');
    drawLeaf(645, 185, 42, 16, 0.9, '#39614e', '#7fb192');
    drawLeaf(745, 215, 50, 20, -0.65, '#2e5140', '#6d9c7e');
    drawLeaf(810, 150, 44, 17, -0.25, '#2b4c3d', '#629476');
    drawLeaf(785, 285, 40, 15, 0.6, '#39604d', '#78a98a');

    // Light cream ceramic vase with subtle warm highlights (tricky white-on-white edge test!)
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(575, 405);
    ctx.lineTo(705, 405);
    ctx.bezierCurveTo(715, 445, 760, 495, 770, 585);
    ctx.bezierCurveTo(780, 680, 740, 755, 695, 778);
    ctx.lineTo(585, 778);
    ctx.bezierCurveTo(540, 755, 500, 680, 510, 585);
    ctx.bezierCurveTo(520, 495, 565, 445, 575, 405);
    ctx.closePath();

    const vg = ctx.createLinearGradient(500, 520, 775, 520);
    vg.addColorStop(0, '#c86f4c');
    vg.addColorStop(0.26, '#e28f67');
    vg.addColorStop(0.45, '#f0b18c');
    vg.addColorStop(0.75, '#b65b3a');
    vg.addColorStop(1, '#7a3520');
    ctx.fillStyle = vg;
    ctx.fill();

    // Rim highlight ring
    ctx.fillStyle = '#5e2918';
    ctx.beginPath();
    ctx.ellipse(640, 405, 65, 11, 0, 0, Math.PI * 2);
    ctx.fill();

    // Crisp geometric off-white ceramic collar band (great test for Redmean & CC FX!)
    ctx.globalCompositeOperation = 'source-atop';
    const bandG = ctx.createLinearGradient(500, 480, 775, 480);
    bandG.addColorStop(0, '#d5d2ca');
    bandG.addColorStop(0.32, '#f1efe9');
    bandG.addColorStop(0.65, '#dad5cb');
    bandG.addColorStop(1, '#9d978c');
    ctx.fillStyle = bandG;
    ctx.fillRect(490, 498, 300, 48);

    // Subtle matte terracotta glaze stripe
    ctx.fillStyle = '#2d474e';
    ctx.fillRect(490, 546, 300, 14);
    ctx.restore();

    // Tiny subtle JPEG-like background grain
    c.toBlob((blob) => resolve(blob), 'image/jpeg', 0.88);
  });
}
