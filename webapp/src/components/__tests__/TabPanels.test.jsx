/**
 * The panels of Blueprint's tabs when we render them ourselves.
 * Run with: cd webapp && npm test -- TabPanels
 */
import { useState } from 'react';
import { Tab, Tabs } from '@blueprintjs/core';
import { fireEvent, render, screen } from '@testing-library/react';

import { TabPanels } from '../TabPanels';

const tabs = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }, { id: 'three', title: 'Three' }];
const Page = () => {
  const [selected, setSelected] = useState('one');
  return <>
    <Tabs id="page-tabs" selectedTabId={selected} onChange={setSelected}>
      {tabs.map(tab => <Tab key={tab.id} id={tab.id} title={tab.title}/>)}
    </Tabs>
    <TabPanels parentId="page-tabs" tabs={tabs} selected={selected}>
      <input aria-label="Search"/>
      {selected === 'two' && <p>Second</p>}
    </TabPanels>
  </>;
};

test('every tab controls a panel that exists, the selected one is named by its tab', () => {
  render(<Page/>);
  for (const { title } of tabs) {
    fireEvent.click(screen.getByRole('tab', { name: title }));
    for (const tab of screen.getAllByRole('tab'))
      expect(document.getElementById(tab.getAttribute('aria-controls'))).toHaveAttribute('role', 'tabpanel');
    // the others are hidden
    expect(screen.getByRole('tabpanel')).toBe(screen.getByRole('tabpanel', { name: title }));
  }
});

test('what the tabs share keeps its state', () => {
  render(<Page/>);
  const search = screen.getByRole('textbox', { name: 'Search' });
  fireEvent.change(search, { target: { value: 'night' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Two' }));
  expect(screen.getByText('Second')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Search' })).toBe(search);
  expect(search).toHaveValue('night');
});
