// Run with Node and @resvg/resvg-js 2.6.2 to refresh the packaged Fire TV tiles.
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { Resvg } = require('@resvg/resvg-js')

const res = join(__dirname, '../app/src/main/res')
const vector = readFileSync(join(res, 'drawable/marquee_wordmark.xml'), 'utf8')

// The two named groups in the Android drawable contain filled paths only.
function paths(name) {
  const body = vector.split(`android:name="${name}">`)[1].split('</group>')[0]
  const shapes = [...body.matchAll(/<path\s+android:fillColor="([^"]+)"\s+android:pathData="([^"]+)"\s*\/>/g)]
  if (!shapes.length || shapes.length !== body.split('<path').length - 1) {
    throw new Error(`Unsupported vector markup in ${name}`)
  }
  return shapes.map(([, fill, d]) => `<path fill="${fill}" d="${d}"/>`).join('')
}

// Fire OS on the 4K Stick (AFTMM) fits android:icon into a square, even
// inside a wide tile. Reserve the full name for android:banner and the app.
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120">
  <defs>
    <radialGradient id="glow" cx="50%" cy="12%" r="90%">
      <stop stop-color="#500c1c"/>
      <stop offset=".62" stop-color="#190912"/>
      <stop offset="1" stop-color="#09090e"/>
    </radialGradient>
  </defs>
  <rect width="120" height="120" rx="23" fill="url(#glow)"/>
  <g transform="translate(17 19)">${paths('monogram')}</g>
</svg>`

const banner = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360">
  <defs>
    <radialGradient id="light" cx="50%" cy="33%" r="64%">
      <stop stop-color="#480919"/>
      <stop offset=".55" stop-color="#170810"/>
      <stop offset="1" stop-color="#08080c"/>
    </radialGradient>
  </defs>
  <rect width="640" height="360" fill="url(#light)"/>
  <g transform="translate(234 49) scale(2)">${paths('monogram')}</g>
  <g transform="translate(34 225)">${paths('lettering')}</g>
</svg>`

function render(source, file, width) {
  const svg = new Resvg(source, { fitTo: { mode: 'width', value: width } })
  writeFileSync(join(res, file), svg.render().asPng())
}

render(banner, 'drawable-nodpi/banner.png', 1280)
render(banner, 'drawable-xhdpi/banner.png', 640)
for (const [density, width] of Object.entries({mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192})) {
  render(icon, `mipmap-${density}/ic_launcher.png`, width)
}
