import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { StoreIdentityTab } from '../../src/app/components/store-customization/StoreIdentityTab';
import { StoreSettingsSaveButton } from '../../src/app/components/store-customization/StoreSettingsSaveButton';
import '../../src/styles/index.css';

function Fixture() {
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const [uploadCount, setUploadCount] = useState(0);
  const [saveCount, setSaveCount] = useState(0);
  const holdUpload = async () => {
    setUploadCount((count) => count + 1);
    setUploadingBanner(true);
    await new Promise((resolve) => window.setTimeout(resolve, 1500));
    setUploadingBanner(false);
  };

  return (
    <main className="mx-auto max-w-5xl p-4">
      <output data-testid="upload-count">{uploadCount}</output>
      <output data-testid="save-count">{saveCount}</output>
      <StoreSettingsSaveButton
        saving={false}
        uploadingBanner={uploadingBanner}
        onClick={() => setSaveCount((count) => count + 1)}
        label="Salvar todas as configurações"
        savingLabel="Salvando"
      />
      <StoreIdentityTab
        formData={{ catalogStoreName: 'Luisices', catalogHeaderBgColor: 'white' } as any}
        handleChange={() => {}}
        catalogBanners={[]}
        catalogBannerAutoPlay
        setCatalogBannerAutoPlay={() => {}}
        catalogBannerInterval={5}
        setCatalogBannerInterval={() => {}}
        uploadingBanner={uploadingBanner}
        handleAddBanner={holdUpload}
        handleRemoveBanner={async () => {}}
        handleUpdateBannerField={() => {}}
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
