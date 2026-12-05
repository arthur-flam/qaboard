// A list field of a record that offers values to pick (`field.options`: [{value, label, group}], e.g. the events of
// notifications), grouped, searched by label, value or group. Other values can be typed, e.g. patterns like auth.*
import { Button, Menu, MenuDivider, MenuItem } from "@blueprintjs/core";
import { MultiSelect } from "@blueprintjs/select";


export const optionLabel = (field, value) => field.options?.find(option => option.value === value)?.label ?? value;

const normalize = text => String(text ?? '').toLowerCase();

export const matchesOption = (query, option) => {
  const text = normalize(`${option.label} ${option.value} ${option.group ?? ''}`);
  return normalize(query).split(/\s+/).filter(Boolean).every(word => text.includes(word));
};


export const OptionsInput = ({ id, field, value, onChange, intent }) => {
  const selected = value.map(v => field.options.find(option => option.value === v) ?? { value: v, label: v });
  const is_selected = option => value.includes(option.value);
  const toggle = option => onChange(is_selected(option) ? value.filter(v => v !== option.value) : [...value, option.value]);

  const renderItem = (option, { handleClick, handleFocus, modifiers }) => modifiers.matchesPredicate ? <MenuItem
    key={option.value}
    active={modifiers.active}
    icon={is_selected(option) ? 'tick' : 'blank'}
    text={option.label}
    label={option.value}
    onClick={handleClick}
    onFocus={handleFocus}
    shouldDismissPopover={false}
    roleStructure="listoption"
  /> : null;

  // the options under their group's title
  const renderList = ({ filteredItems, renderItem, itemsParentRef, renderCreateItem, query }) => {
    const rendered = [];
    let group = null;
    filteredItems.forEach((option, index) => {
      if (option.group && option.group !== group) {
        group = option.group;
        rendered.push(<MenuDivider key={`group-${group}`} title={group}/>);
      }
      rendered.push(renderItem(option, index));
    });
    // patterns, e.g. project.*: other text is searched in the options
    const create = query.includes('*') && !field.options.some(option => option.value === query.trim()) ? renderCreateItem() : null;
    return <Menu ulRef={itemsParentRef} role="listbox" style={{ maxHeight: 320, overflow: 'auto' }}>
      {create}
      {rendered.length ? rendered : !create && <MenuItem disabled text="Nothing matches"/>}
    </Menu>;
  };

  return <MultiSelect
    items={field.options}
    selectedItems={selected}
    itemPredicate={matchesOption}
    itemRenderer={renderItem}
    itemListRenderer={renderList}
    itemsEqual="value"
    onItemSelect={toggle}
    tagRenderer={option => option.label === option.value ? option.value : option.label}
    createNewItemFromQuery={query => ({ value: query.trim(), label: query.trim() })}
    createNewItemRenderer={(query, active, handleClick) => <MenuItem
      key="create"
      icon="add"
      text={<>Use <code>{query.trim()}</code></>}
      active={active}
      onClick={handleClick}
      shouldDismissPopover={false}
    />}
    resetOnSelect
    placeholder={field.placeholder ?? 'Choose…'}
    popoverProps={{ minimal: true, matchTargetWidth: true }}
    tagInputProps={{
      intent,
      inputProps: { id, 'aria-label': field.label },
      onRemove: (_tag, index) => onChange(value.filter((_, i) => i !== index)),
      rightElement: value.length > 0 ? <Button icon="cross" aria-label={`Clear ${field.label}`} variant="minimal" onClick={() => onChange([])}/> : undefined,
    }}
    fill
  />;
};
