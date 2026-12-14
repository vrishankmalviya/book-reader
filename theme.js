// Applies the colour theme to the app chrome (library, panels, toolbars).
const META = { light: '#ffffff', sepia: '#f8f0dd', dark: '#222128', black: '#111111' };
export function applyAppTheme(theme) {
  document.body.dataset.theme = theme || 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META[theme] || META.light);
}
