export interface CatalogBannerImageRefs {
  imageUrl: string;
  mobileImageUrl?: string;
}

/** Lista as fontes persistidas de um banner sem agendar URL vazia ou duplicada. */
export function getCatalogBannerImageUrls(banner: CatalogBannerImageRefs): string[] {
  return [...new Set([banner.imageUrl, banner.mobileImageUrl].filter((url): url is string => Boolean(url)))];
}

/** Exclui cada objeto persistido uma vez, mesmo se a lista de remoções tiver duplicatas. */
export async function deleteCatalogBannerImages(
  imageUrls: string[],
  deleteImage: (url: string) => Promise<void>,
): Promise<void> {
  await Promise.all([...new Set(imageUrls.filter(Boolean))].map((url) => deleteImage(url)));
}
