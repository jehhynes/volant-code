import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount } from '../../shell/island.js';
import { projectColor, projectInitials, ProjectTile } from '../projectsMenu.js';

describe('project tiles', () => {
  const hosts: HTMLElement[] = [];
  const draw = (node: Parameters<typeof mount>[1]): HTMLElement => {
    const host = document.createElement('div');

    hosts.push(host);
    mount(host, node);
    return host;
  };

  afterEach(() => hosts.splice(0).forEach(unmount));

  it("takes the first letters of the name's first two words, a capital after a small letter in the first word starting a second", () => {
    expect(['BlueHarbor', 'Acme Storefront', 'acme', 'Contoso', 'BlueHarbor Tools', 'ACME', 'iPhone apps', '  '].map(projectInitials)).toEqual(['BH', 'AS', 'AC', 'CO', 'BH', 'AC', 'IP', '?']);
  });

  it('draws its abbreviation on its colour where settings set them, else its initials on the colour its key hashes to', () => {
    const set = draw(<ProjectTile project={{ key: 'contoso', name: 'Contoso', color: 'teal', abbreviation: 'C1' }} size="menu" />).querySelector('.project-tile')!;
    const unset = draw(<ProjectTile project={{ key: 'blue-harbor', name: 'BlueHarbor' }} size="menu" />).querySelector('.project-tile')!;
    const unknown = draw(<ProjectTile project={{ key: 'blue-harbor', name: 'BlueHarbor', color: 'orange' }} size="menu" />).querySelector('.project-tile')!;

    expect([set.textContent, set.classList.contains('tile-teal')]).toEqual(['C1', true]);
    expect([unset.textContent, unset.classList.contains(`tile-${projectColor('blue-harbor')}`)]).toEqual(['BH', true]);
    // A colour this build does not know, as from a newer server, falls back to the hashed one.
    expect(unknown.classList.contains(`tile-${projectColor('blue-harbor')}`)).toBe(true);
  });
});
