import React from 'react';
import { createRoot } from 'react-dom/client';
import { BannerCarousel } from '../../src/app/components/catalog/BannerCarousel';
import '../../src/styles/index.css';

const params = new URLSearchParams(window.location.search);
const count = Math.max(0, Math.min(8, Number(params.get('count') ?? 3)));
const fallbackRatio = params.get('ratio') === '3' ? 3 : 4;
const ratios = (params.get('ratios') || '').split(',').map(Number);
const stableFrame = params.get('stable') !== 'false';
const banners = Array.from({ length: count }, (_, index) => ({
  id: `banner-${index + 1}`,
  imageUrl: (() => {
    const ratio = ratios[index] || fallbackRatio;
    if (params.get('external') === 'true') return `https://example.com/banner-${index + 1}-${ratio}.svg`;
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ratio * 300} 300"><rect width="${ratio * 300}" height="300" fill="${index % 2 ? 'lavenderblush' : 'lightblue'}"/><text x="${ratio * 150}" y="160" text-anchor="middle" font-size="48">Banner ${index + 1}</text></svg>`)}`;
  })(),
  ...(params.get('legacy') === 'true' ? {} : { mobileImageUrl: `https://example.com/banner-${index + 1}-mobile.webp` }),
  title: `Banner ${index + 1}`,
  linkUrl: `https://example.com/banner-${index + 1}`,
}));

createRoot(document.getElementById('root')!).render(
  <main className="mx-auto max-w-7xl p-4">
    <BannerCarousel
      banners={banners}
      intervalSeconds={Number(params.get('interval') || 5)}
      autoPlay={params.get('autoplay') === 'true'}
      showControls={params.get('controls') !== 'false'}
      storeName="Luisices"
      aspectRatioClass={stableFrame ? 'aspect-[3/1]' : 'aspect-[3.2/1] sm:aspect-[4/1] md:aspect-[4.5/1]'}
      fillLetterbox={params.get('fill') !== 'false'}
    />
  </main>,
);
