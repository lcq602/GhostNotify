import { createApp } from 'vue';
import './styles/variables.css';
import './styles/desktop.css';
import './styles/animations.css';

const isSettingsView = new URLSearchParams(location.search).get('view') === 'settings';
const view = isSettingsView ? import('./views/SettingsView.vue') : import('./App.vue');
view.then(({ default: Root }) => createApp(Root).mount('#app'));
