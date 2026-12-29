import React from 'react';
import { useAppRoute } from './router';
import { SlicinPage } from './pages/SlicinPage';
import { KeyinPage } from './instruments/keyin/KeyinPage';
import { AboutPage } from './pages/AboutPage';

export const App: React.FC = () => {
  const route = useAppRoute();
  if (route === 'keyin') return <KeyinPage />;
  if (route === 'about') return <AboutPage />;
  return <SlicinPage />;
};

export default App;
