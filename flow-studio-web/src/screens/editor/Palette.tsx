import { forwardRef, useMemo, useState } from 'react';
import { BLOCK_DRAG_TYPE } from '../../graph';
import { Button, Icon } from '../../design';
import { t } from '../../i18n';
import { isPresetItem, itemLabel, matchesSearch, PALETTE_GROUPS, PALETTE_ITEMS, PRESET_ITEMS } from './blocks';

const ALL_ITEMS = [...PALETTE_ITEMS, ...PRESET_ITEMS];

export interface PaletteProps {
    /** Adds the item at a free spot in the visible area. */
    onAdd(itemId: string): void;
}

/** Grouped, searchable blocks (accent-insensitive). Click adds a block; drag drops it where it lands. */
export const Palette = forwardRef<HTMLInputElement, PaletteProps>(function Palette({ onAdd }, searchRef) {
    const [query, setQuery] = useState('');
    const groups = useMemo(
        () => PALETTE_GROUPS.map(group => ({ group, items: ALL_ITEMS.filter(entry => entry.group === group && matchesSearch(entry, query)) })).filter(entry => entry.items.length),
        [query]
    );
    return (
        <nav className="fs-palette" aria-label={t('editor.palette.title')} data-testid="palette">
            <div className="fs-palette__search">
                <Icon name="search" size={14} />
                <input
                    ref={searchRef}
                    className="fs-palette__input"
                    type="search"
                    data-testid="palette-search"
                    aria-label={t('editor.palette.search')}
                    placeholder={t('editor.palette.search')}
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    onKeyDown={event => {
                        if (event.key === 'Escape' && query) {
                            event.stopPropagation();
                            setQuery('');
                        }
                    }}
                />
                {query ? <Button size="sm" variant="ghost" icon="x" iconOnly aria-label={t('editor.palette.clear')} data-testid="palette-clear" onClick={() => setQuery('')} /> : <kbd className="fs-kbd">/</kbd>}
            </div>
            <div className="fs-palette__list">
                {groups.length ? groups.map(({ group, items }) => (
                    <section key={group} className="fs-palette__group" aria-labelledby={`palette-group-${group}`} data-testid={`palette-group-${group}`}>
                        <h2 id={`palette-group-${group}`} className="fs-label">{t(`editor.palette.groups.${group}`)}</h2>
                        <ul>
                            {items.map(entry => (
                                <li key={entry.id}>
                                    <button
                                        type="button"
                                        className={`fs-pitem fs-fam-${isPresetItem(entry) ? 'ai' : entry.group}`}
                                        data-testid={isPresetItem(entry) ? `palette-preset-${entry.id}` : `palette-item-${entry.id}`}
                                        draggable={entry.type !== 'trigger'}
                                        onDragStart={event => {
                                            event.dataTransfer.setData(BLOCK_DRAG_TYPE, entry.id);
                                            event.dataTransfer.effectAllowed = 'copy';
                                        }}
                                        onClick={() => onAdd(entry.id)}
                                    >
                                        <span className="fs-pitem__tile" aria-hidden="true"><Icon name={entry.icon} size={14} /></span>
                                        <span className="fs-pitem__text">
                                            <b>{itemLabel(entry)}</b>
                                            <span>{t(`editor.palette.items.${entry.id}.description`)}</span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                )) : (
                    <div className="fs-palette__empty" data-testid="palette-empty" role="status">
                        <p>{t('editor.palette.empty', { query })}</p>
                        <Button size="sm" onClick={() => setQuery('')}>{t('editor.palette.clear')}</Button>
                    </div>
                )}
            </div>
            <p className="fs-palette__hint">{t('editor.palette.hint')}</p>
        </nav>
    );
});
