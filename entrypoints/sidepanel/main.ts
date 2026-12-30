import { mount } from 'svelte';
import App from '../popup/App.svelte';
import '../popup/app.css';

// The popup's app in Chrome's side panel, at the full height of the window.
// It stays open while the viewer moves between tabs and videos.
document.documentElement.lang = browser.i18n.getUILanguage();

const app = mount(App, {
  target: document.getElementById('app')!,
  props: { panel: true },
});

export default app;
