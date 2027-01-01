import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { StoreIdentityTab } from '../../src/app/components/store-customization/StoreIdentityTab';
import { StoreSettingsSaveButton } from '../../src/app/components/store-customization/StoreSettingsSaveButton';
import { useCatalogBannerRotationDraft } from '../../src/app/hooks/useCatalogBannerRotationDraft';
import '../../src/styles/index.css';

function Fixture() {
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [uploadCount, setUploadCount] = useState(0);
  const [saveCount, setSaveCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [savingBannerIndex, setSavingBannerIndex] = useState<number | null>(null);
  const rotation = useCatalogBannerRotationDraft();
  const [persistedRotation, setPersistedRotation] = useState({ interval: 5, autoPlay: true });
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [catalogBanners, setCatalogBanners] = useState([
    { id: 'banner-1', imageUrl: '/banner-one.svg', title: '', linkUrl: '' },
    { id: 'banner-2', imageUrl: '/banner-two.svg', title: '', linkUrl: '' },
  ]);
  const [persistedBanners, setPersistedBanners] = useState(catalogBanners);
  useEffect(() => {
    rotation.hydrate(persistedRotation);
  }, [persistedRotation, rotation.hydrate, settingsRevision]);
  const holdUpload = async () => {
    setUploadCount((count) => count + 1);
    setUploadingBanner(true);
    await new Promise((resolve) => window.setTimeout(resolve, 1500));
    setUploadingBanner(false);
  };
  const handleUpdateBannerField = (index: number, field: 'title' | 'linkUrl', value: string) => {
    setCatalogBanners((current) => current.map((banner, i) => i === index ? { ...banner, [field]: value } : banner));
  };
  const saveBannerDetails = async (index: number) => {
    setSaving(true);
    setSavingBannerIndex(index);
    await new Promise((resolve) => window.setTimeout(resolve, 2500));
    setPersistedBanners(catalogBanners.map((banner) => ({ ...banner })));
    setSettingsRevision((revision) => revision + 1);
    setSavingBannerIndex(null);
    setSaving(false);
  };

  return (
    <main className="mx-auto max-w-5xl p-4">
      <output data-testid="upload-count">{uploadCount}</output>
      <output data-testid="save-count">{saveCount}</output>
      <output data-testid="metadata-saving">{savingBannerIndex !== null ? 'true' : 'false'}</output>
      <output data-testid="banner-rotation-draft">{`${rotation.interval}|${rotation.autoPlay}`}</output>
      <output data-testid="persisted-banner-title">{persistedBanners[1]?.title}</output>
      <button type="button" onClick={() => setCatalogBanners(persistedBanners.map((banner) => ({ ...banner })))}>Simular recarga</button>
      <StoreSettingsSaveButton
        saving={saving || savingBannerIndex !== null}
        uploadingBanner={uploadingBanner}
        onClick={() => {
          setSaveCount((count) => count + 1);
          setPersistedRotation({ interval: rotation.interval, autoPlay: rotation.autoPlay });
          rotation.markPersisted();
          setSettingsRevision((revision) => revision + 1);
        }}
        label="Salvar todas as configurações"
        savingLabel="Salvando"
      />
      <StoreIdentityTab
        formData={{ catalogStoreName: 'Luisices', catalogHeaderBgColor: 'white' } as any}
        handleChange={() => {}}
        catalogBanners={catalogBanners}
        catalogBannerAutoPlay={rotation.autoPlay}
        setCatalogBannerAutoPlay={rotation.updateAutoPlay}
        catalogBannerInterval={rotation.interval}
        setCatalogBannerInterval={rotation.updateInterval}
        saving={saving}
        uploadingBanner={uploadingBanner}
        handleAddBanner={holdUpload}
        handleRemoveBanner={async () => {}}
        handleUpdateBannerField={handleUpdateBannerField}
        handleSaveBannerDetails={saveBannerDetails}
        savingBannerIndex={savingBannerIndex}
        handleMoveBanner={() => {}}
        currentCatalogLogo={null}
        uploadingLogo={false}
        handleLogoUpload={async () => {}}
        handleLogoRemove={async () => {}}
        currentCatalogHeaderBackground={null}
        uploadingHeaderBackground={false}
        handleHeaderBackgroundUpload={async () => {}}
        handleHeaderBackgroundRemove={async () => {}}
      />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
