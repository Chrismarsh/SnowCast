import { mount } from 'svelte';
import 'ol/ol.css';
import '../theme.css';
import './extract.css';
import Extract from './Extract.svelte';

mount(Extract, { target: document.getElementById('app')! });
