import { defineManifest } from '@crxjs/vite-plugin';

export default defineManifest({
  manifest_version: 3,
  name: 'Atelier 3D — Virtual Fit & Styling Studio',
  version: '0.1.0',
  description:
    'Capture clothing items and size guides from any store and mix-and-match them on a parametric 3D mannequin.',
  permissions: [
    'sidePanel',
    'activeTab',
    'scripting',
    'tabs',
    'storage',
    'declarativeNetRequestWithHostAccess',
  ],
  host_permissions: ['https://*/*', 'http://*/*'],
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  side_panel: {
    default_path: 'src/sidepanel/index.html',
  },
  action: {
    default_title: 'Open Atelier 3D Studio',
  },
});
