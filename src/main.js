import { createApp } from 'vue';
import './styles/variables.css';
import './styles/desktop.css';
import './styles/animations.css';
import App from './App.vue';
import SettingsView from './views/SettingsView.vue';

const params = new URLSearchParams(window.location.search);
const isSettingsView = params.get('view') === 'settings';

createApp(isSettingsView ? SettingsView : App).mount('#app');
