import { describe, expect, test } from '@rstest/core';
import { NestedName } from './nested-name';

describe('NestedName', () => {
    test('splits folders from the name', () => {
        const name = new NestedName('admin/panel/users');

        expect(name.folders).toEqual(['admin', 'panel']);
        expect(name.folderName).toBe('users');
        expect(name.fileName).toBe('admin-panel-users');
        expect(name.ClassName).toBe('AdminPanelUsers');
        expect(name.classNameSegments).toEqual(['Admin', 'Panel', 'Users']);
    });

    test('accepts a name without folders', () => {
        const name = new NestedName('user-list');

        expect(name.folders).toEqual([]);
        expect(name.folderName).toBe('user-list');
        expect(name.fileName).toBe('user-list');
        expect(name.ClassName).toBe('UserList');
    });

    test('ignores empty segments, spaces and backslashes', () => {
        const name = new NestedName(' /admin// panel\\users/ ');

        expect(name.folders).toEqual(['admin', 'panel']);
        expect(name.fileName).toBe('admin-panel-users');
    });

    test('converts kebab-case segments', () => {
        const name = new NestedName('admin-area/user-list');

        expect(name.folderName).toBe('user-list');
        expect(name.fileName).toBe('admin-area-user-list');
        expect(name.ClassName).toBe('AdminAreaUserList');
    });

    test('rejects empty names and dot segments', () => {
        expect(NestedName.validate(' / ')).not.toBe(true);
        expect(NestedName.validate('../users')).not.toBe(true);
        expect(NestedName.validate('admin/./users')).not.toBe(true);
        expect(NestedName.validate('admin/users')).toBe(true);
    });

    test('names path parameters of pages as REST endpoints do', () => {
        const name = new NestedName('orders/:orderId/items/:itemId');

        expect(name.folders).toEqual(['orders', '_orderId_', 'items']);
        expect(name.folderName).toBe('_itemId_');
        expect(name.fileName).toBe('orders-_orderId_-items-_itemId_');
        expect(name.ClassName).toBe('Orders_orderId_Items_itemId_');
        expect(name.parameters).toEqual(['orderId', 'itemId']);
        expect(name.routeSegments).toEqual([
            'orders',
            '[orderId]',
            'items',
            '[itemId]'
        ]);
        expect(name.name).toBe('orders/:orderId/items/:itemId');
        expect(new NestedName('orders/_orderId_').name).toBe('orders/:orderId');
    });

    test('allows path parameters only in page names', () => {
        expect(NestedName.validate('orders/:orderId')).not.toBe(true);
        expect(NestedName.validatePage('orders/:orderId')).toBe(true);
        expect(NestedName.validatePage('orders/:order-id')).not.toBe(true);
        expect(NestedName.validatePage('orders/:id/items/:id')).not.toBe(true);
    });
});
