// The browser build inlines exactly these masks, including in the worker.
// Keep the headless VM independent of Vite and its ambient client types.
interface ImportMeta {
  glob<T>(pattern: './assets/particle_shapes/*.png',
    options: { eager: true; query: '?inline'; import: 'default' }): Record<string, T>
}
