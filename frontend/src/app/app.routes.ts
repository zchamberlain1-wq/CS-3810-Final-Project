import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./pages/landing').then((m) => m.LandingPage),
    title: 'Skim',
  },
  {
    path: 'search',
    loadComponent: () => import('./pages/search').then((m) => m.SearchPage),
    title: 'Skim — Search',
  },
  {
    path: 'stats',
    loadComponent: () => import('./pages/stats').then((m) => m.StatsPage),
    title: 'Skim — Statistics',
  },
  { path: '**', redirectTo: '' },
];
