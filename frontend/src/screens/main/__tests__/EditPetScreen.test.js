// CHW-191: Edit pet reads its strings from i18n. The preview sentence wraps
// the (bold, user-typed) pet name, so each language keeps its own word order
// around it and the name itself is never translated.

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('@expo/ui/community/datetime-picker', () => () => null);
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('../../../services/imagePicker', () => ({ pickAndUploadImage: jest.fn() }));
jest.mock('../../../components/Toast', () => ({ showToast: jest.fn(), ToastHost: () => null }));
// The real dialog mounts a gesture-handler Sheet (native module); a stub keeps its props.
jest.mock('../../../components/ConfirmDialog', () => function ConfirmDialog() { return null; });
let mockPets = [];
let mockUser = { id: 'u1' };
const mockUpdatePet = jest.fn((id, updates) => Promise.resolve({ id, ...updates }));
const mockDeletePet = jest.fn(() => Promise.resolve(true));
const mockLeavePet = jest.fn(() => Promise.resolve(true));
jest.mock('../../../hooks/usePetRecords', () => ({ usePetRecords: () => mockPets }));
jest.mock('../../../context/DataContext', () => ({
  useData: () => ({
    updatePet: mockUpdatePet,
    deletePet: mockDeletePet,
    leavePet: mockLeavePet,
  }),
}));
jest.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));

import React from 'react';
import { Text, TextInput } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import i18n from '../../../i18n';
import EditPetScreen from '../EditPetScreen';

// A Text's full string, nested Texts included.
const flat = (node) => (node.children || []).map((c) => (typeof c === 'string' ? c : flat(c))).join('');
const texts = (tree) => tree.root.findAllByType(Text).map(flat);

const mockNavigation = { goBack: jest.fn(), popToTop: jest.fn() };

function render() {
  let tree;
  act(() => {
    tree = TestRenderer.create(
      <EditPetScreen route={{ params: { petId: 'p1' } }} navigation={mockNavigation} />,
    );
  });
  return tree;
}

beforeEach(() => {
  // The signed-in user owns Luna unless a test says otherwise.
  mockUser = { id: 'u1' };
  mockPets = [{ id: 'p1', name: 'Luna', type: 'cat', breed: '', color: '#ffddb8', ownerId: 'u1' }];
  mockUpdatePet.mockClear();
  mockDeletePet.mockClear();
  mockLeavePet.mockClear();
  require('../../../components/Toast').showToast.mockClear();
});

afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en');
  });
});

test('English copy is unchanged', () => {
  const tree = render();
  expect(texts(tree)).toEqual(expect.arrayContaining([
    'Edit Luna', 'This is how Luna will appear across the app.', 'Cat', 'Remove Luna', 'Breed (optional)',
  ]));
  act(() => tree.unmount());
});

test('French: chrome and species labels translated, the name kept as typed', async () => {
  await act(async () => {
    await i18n.changeLanguage('fr');
  });
  const tree = render();
  expect(texts(tree)).toEqual(expect.arrayContaining([
    'Modifier Luna', "Voici comment Luna apparaîtra dans l'application.", 'Chat', 'Supprimer Luna',
  ]));
  act(() => tree.unmount());
});

test('French: a suggested breed shows in French and is saved back in English', async () => {
  mockPets = [{ id: 'p1', name: 'Luna', type: 'cat', breed: 'Mixed', color: '#ffddb8' }];
  await act(async () => {
    await i18n.changeLanguage('fr');
  });
  const tree = render();
  const breed = () => tree.root.findAllByType(TextInput).find((n) => n.props.value !== undefined && n.props.placeholder === i18n.t('editPet.breedPlaceholder'));
  expect(breed().props.value).toBe('Croisé');

  const save = tree.root.find((n) => n.props.label === i18n.t('editPet.saveChanges') && typeof n.props.onPress === 'function');
  await act(async () => {
    await save.props.onPress();
  });
  expect(mockUpdatePet).toHaveBeenCalledWith('p1', expect.objectContaining({ breed: 'Mixed' }));
  act(() => tree.unmount());
});

// CHW-229: only the owner can delete a pet (the API answers co-owners with
// 403). The owner gets Remove; a co-owner gets Leave (the profile's action)
// in the same place, so nobody sees a button that can only fail.
describe('the danger zone', () => {
  // The danger zone's Pressable (the element that owns onPress), by its label.
  const dangerButton = (tree, label) => tree.root.findAll((n) => n.props.accessibilityRole === 'button'
    && typeof n.props.onPress === 'function' && n.findAllByType(Text).some((x) => flat(x) === label))[0];
  const { showToast } = require('../../../components/Toast');
  const { ConfirmDialog } = require('../../../components');
  const dialog = (tree) => tree.root.findByType(ConfirmDialog);

  test('the owner removes the pet, after confirming', async () => {
    const tree = render();

    expect(dangerButton(tree, 'Leave this pet')).toBeUndefined();
    act(() => dangerButton(tree, 'Remove Luna').props.onPress());
    expect(dialog(tree).props.visible).toBe(true);
    expect(dialog(tree).props.title).toBe('Remove Luna?');

    await act(async () => dialog(tree).props.onConfirm());
    expect(mockNavigation.popToTop).toHaveBeenCalled();
    expect(mockDeletePet).toHaveBeenCalledWith('p1');
    expect(mockLeavePet).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  test('a co-owner gets Leave instead of Remove, with the leave confirmation', async () => {
    mockUser = { id: 'u2' };
    const tree = render();

    expect(dangerButton(tree, 'Remove Luna')).toBeUndefined();
    expect(texts(tree)).toContain('Only the owner can remove Luna. You can stop being a co-owner instead; you\'ll lose access to their records.');
    act(() => dangerButton(tree, 'Leave this pet').props.onPress());
    expect(dialog(tree).props.title).toBe('Leave pet?');

    await act(async () => dialog(tree).props.onConfirm());
    expect(mockNavigation.popToTop).toHaveBeenCalled();
    expect(mockLeavePet).toHaveBeenCalledWith('p1');
    expect(mockDeletePet).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled(); // success is the list without the pet
    act(() => tree.unmount());
  });

  test('a failed leave says so (the user is already back on the list)', async () => {
    mockUser = { id: 'u2' };
    mockLeavePet.mockResolvedValueOnce(false);
    const tree = render();

    act(() => dangerButton(tree, 'Leave this pet').props.onPress());
    await act(async () => dialog(tree).props.onConfirm());
    expect(showToast).toHaveBeenCalledWith("Couldn't leave Luna. Try again.");
    act(() => tree.unmount());
  });

  test('owner ids compare as strings, like petById (API ids can be numbers)', () => {
    mockUser = { id: 7 };
    mockPets = [{ ...mockPets[0], ownerId: '7' }];
    const tree = render();

    expect(dangerButton(tree, 'Remove Luna')).toBeDefined();
    act(() => tree.unmount());
  });
});

describe('extended pet profile fields', () => {
  test('omits weight when unchanged, sends weight & toggled details when edited, and can remove avatar', async () => {
    mockPets = [{
      id: 'p1',
      name: 'Luna',
      type: 'cat',
      breed: 'Siamese',
      birthday: '2023-05-10',
      adoptedOn: '2023-07-01',
      weight: 4.5,
      weightUnit: 'kg',
      gender: 'female',
      microchipped: false,
      color: '#ffddb8',
      avatarUrl: '/uploads/luna.jpg',
      ownerId: 'u1',
    }];
    const tree = render();

    // Save without touching weight -> weight is omitted so no duplicate weight log is created.
    const saveBtn = () => tree.root.find((n) => n.props.label === i18n.t('editPet.saveChanges') && typeof n.props.onPress === 'function');
    await act(async () => {
      await saveBtn().props.onPress();
    });
    expect(mockUpdatePet).toHaveBeenCalledTimes(1);
    const firstPayload = mockUpdatePet.mock.calls[0][1];
    expect(firstPayload.weight).toBeUndefined();
    expect(firstPayload).toMatchObject({
      birthday: '2023-05-10',
      adoptedOn: '2023-07-01',
      weightUnit: 'kg',
      gender: 'female',
      microchipped: false,
      avatarUrl: '/uploads/luna.jpg',
    });

    // Edit weight, clear birthday, remove photo, toggle unit + microchipped.
    mockUpdatePet.mockClear();
    const weightInput = tree.root.findAllByType(TextInput).find((n) => n.props.keyboardType === 'decimal-pad');
    act(() => weightInput.props.onChangeText('4.8'));

    const clearBirthday = tree.root.find((n) => n.props.accessibilityLabel === 'Clear Birthday' && typeof n.props.onPress === 'function');
    act(() => clearBirthday.props.onPress());

    const removePhoto = tree.root.find((n) => n.props.accessibilityRole === 'button'
      && typeof n.props.onPress === 'function'
      && n.findAllByType(Text).some((x) => flat(x) === 'Remove photo'));
    act(() => removePhoto.props.onPress());

    const unitBtn = tree.root.find((n) => n.props.accessibilityLabel === i18n.t('addPet.unitA11y', { unit: 'kg' }) && typeof n.props.onPress === 'function');
    act(() => unitBtn.props.onPress());

    const chipToggle = tree.root.find((n) => n.props.accessibilityLabel === 'Microchipped' && typeof n.props.onValueChange === 'function');
    act(() => chipToggle.props.onValueChange(true));

    await act(async () => {
      await saveBtn().props.onPress();
    });
    expect(mockUpdatePet).toHaveBeenCalledWith('p1', expect.objectContaining({
      weight: '4.8',
      weightUnit: 'lbs',
      birthday: null,
      adoptedOn: '2023-07-01',
      microchipped: true,
      avatarUrl: null,
    }));
    act(() => tree.unmount());
  });

  test('rejects unparseable weight without calling updatePet', async () => {
    const { showToast } = require('../../../components/Toast');
    const tree = render();
    const weightInput = tree.root.findAllByType(TextInput).find((n) => n.props.keyboardType === 'decimal-pad');
    act(() => weightInput.props.onChangeText('abc'));

    const saveBtn = tree.root.find((n) => n.props.label === i18n.t('editPet.saveChanges') && typeof n.props.onPress === 'function');
    await act(async () => {
      await saveBtn.props.onPress();
    });

    expect(mockUpdatePet).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('Enter a valid weight or leave it blank');
    act(() => tree.unmount());
  });

  test('normalizes legacy non-hex pet color to default swatch hex', async () => {
    mockPets = [{ id: 'p1', name: 'Milo', type: 'dog', breed: 'Golden Retriever', color: 'Golden', ownerId: 'u1' }];
    const tree = render();
    const saveBtn = tree.root.find((n) => n.props.label === i18n.t('editPet.saveChanges') && typeof n.props.onPress === 'function');
    await act(async () => {
      await saveBtn.props.onPress();
    });
    expect(mockUpdatePet).toHaveBeenCalledWith('p1', expect.objectContaining({ color: '#ffddb8' }));
    act(() => tree.unmount());
  });

  test('formats initial weight using the active locale decimal mark (comma in French)', async () => {
    mockPets = [{ id: 'p1', name: 'Milo', type: 'dog', weight: '28.4', weightUnit: 'kg', color: '#ffddb8', ownerId: 'u1' }];
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    const tree = render();
    const weightInput = tree.root.findAllByType(TextInput).find((n) => n.props.keyboardType === 'decimal-pad');
    expect(weightInput.props.value).toBe('28,4');
    act(() => tree.unmount());
  });

  test('does not send weight when switching language between mount and save without editing weight', async () => {
    mockPets = [{ id: 'p1', name: 'Milo', type: 'dog', weight: '28.4', weightUnit: 'kg', color: '#ffddb8', ownerId: 'u1' }];
    const tree = render();

    await act(async () => {
      await i18n.changeLanguage('fr');
    });

    const saveBtn = tree.root.find((n) => n.props.label === i18n.t('editPet.saveChanges') && typeof n.props.onPress === 'function');
    await act(async () => {
      await saveBtn.props.onPress();
    });

    expect(mockUpdatePet).toHaveBeenCalledTimes(1);
    expect(mockUpdatePet.mock.calls[0][1]).not.toHaveProperty('weight');
    act(() => tree.unmount());
  });

  test('caps avatar and preview initial font scaling so initials stay inside fixed circles at accessibility Dynamic Type', () => {
    mockPets = [{ id: 'p1', name: 'Milo', type: 'dog', color: '#ffddb8', ownerId: 'u1' }];
    const tree = render();
    const initialNodes = tree.root.findAllByType(Text).filter((n) => flat(n) === 'M');
    expect(initialNodes).toHaveLength(2);
    initialNodes.forEach((node) => {
      expect(node.props.maxFontSizeMultiplier).toBeLessThanOrEqual(1.3);
    });
    act(() => tree.unmount());
  });
});
