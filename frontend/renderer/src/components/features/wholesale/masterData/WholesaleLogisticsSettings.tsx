import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { fetchJson } from "@renderer/lib/queryClient";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { Pill } from "@renderer/components/ui/Pill";
import { Card, CardHeader } from "@renderer/components/ui/Card";
import { Input } from "@renderer/components/ui/Input";
import { Select } from "@renderer/components/ui/Select";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import {
  CheckIcon,
  CloseIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import {
  CARRIERS_URL,
  COLORS_URL,
  PLACES_URL,
  PRODUCT_GROUPS_URL,
  createWholesaleColor,
  createWholesaleNamedEntity,
  deleteWholesaleColor,
  deleteWholesaleNamedEntity,
  mergeWholesaleProductGroup,
  updateWholesaleColor,
  updateWholesaleNamedEntity,
  type WholesaleColorWire,
  type WholesaleNamedEntityWire,
} from "../shared/api";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesaleCatalogImpact,
  invalidateWholesaleLogistics,
} from "../shared/queryKeys";
import { colorNameProblem } from "../shared/shared";
import { ActionsMenu } from "../shared/ui";
import { useDelayedDelete } from "../shared/useDelayedDelete";

type LogisticsEntityKind = "carriers" | "places" | "product-groups";
export type LogisticsSectionId = LogisticsEntityKind | "colors";

interface SectionConfig {
  kind: LogisticsEntityKind;
  title: string;
  url: string;
  idKey: string;
  placeholder: string;
}

const SECTIONS: SectionConfig[] = [
  {
    kind: "places",
    title: "Places",
    url: PLACES_URL,
    idKey: "place_id",
    placeholder: "e.g. North City 28th Street Gate",
  },
  {
    kind: "product-groups",
    title: "Product groups",
    url: PRODUCT_GROUPS_URL,
    idKey: "product_group_id",
    placeholder: "e.g. Winter Shoes",
  },
  {
    kind: "carriers",
    title: "Carriers",
    url: CARRIERS_URL,
    idKey: "carrier_id",
    placeholder: "e.g. Aung Yadana Express or U Ba",
  },
];

function LogisticsSectionCard({
  session,
  config,
}: {
  session: Session;
  config: SectionConfig;
}): React.JSX.Element {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const delayedDelete = useDelayedDelete<WholesaleNamedEntityWire>();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editVersion, setEditVersion] = useState<number | undefined>(undefined);
  const [pendingHardDelete, setPendingHardDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [mergingSourceId, setMergingSourceId] = useState<string | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [newName, setNewName] = useState("");
  const [newIsRoutePlace, setNewIsRoutePlace] = useState(true);
  const [newIsReceivingGate, setNewIsReceivingGate] = useState(false);
  const [newIsWarehouse, setNewIsWarehouse] = useState(false);
  const [search, setSearch] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showInactive, setShowInactive] = useState(false);

  const query = useQuery<WholesaleNamedEntityWire[]>({
    // The table has its own "Show inactive" control, so its data must include
    // inactive entries instead of relying on the API's active-only default.
    queryKey: [...WHOLESALE_QUERY_KEYS.masterData, config.kind, "including-inactive"],
    queryFn: () =>
      fetchJson<WholesaleNamedEntityWire[]>(
        `${config.url}?active_only=false`,
        session,
      ),
    staleTime: 60_000,
  });

  const rawItems = query.data ?? [];
  useEffect(() => {
    if (config.kind === "places" && query.data) {
      import("./masterData").then(({ hydratePlaces }) => {
        hydratePlaces(query.data.filter((w) => w.active !== false));
      });
    }
  }, [config.kind, query.data]);
  const searchNeedle = search.trim().toLowerCase();
  const items = (showInactive
    ? rawItems
    : rawItems.filter((item) => {
        const id = String(item[config.idKey] ?? item.name ?? "");
        return item.active && !delayedDelete.isPending(id);
      })
  ).filter((item) => !searchNeedle || item.name.toLowerCase().includes(searchNeedle));

  async function handleAdd(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await createWholesaleNamedEntity(session, config.kind, {
        name: trimmed,
        ...(config.kind === "places"
          ? {
              is_route_place: newIsRoutePlace,
              is_receiving_gate: newIsReceivingGate,
              is_warehouse: newIsWarehouse,
            }
          : {}),
      });
      setNewName("");
      setNewIsRoutePlace(true);
      setNewIsReceivingGate(false);
      setNewIsWarehouse(false);
      setIsAdding(false);
      await invalidateWholesaleLogistics(queryClient);
      showToast("success", `${config.title.slice(0, -1)} added.`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error
          ? err.message
          : `Could not add ${config.title.toLowerCase()}.`,
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveEdit(id: string): Promise<void> {
    const trimmed = editName.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await updateWholesaleNamedEntity(session, config.kind, id, {
        name: trimmed,
        expected_version: editVersion,
      });
      setEditingId(null);
      setEditName("");
      setEditVersion(undefined);
      if (config.kind === "product-groups") {
        await invalidateWholesaleCatalogImpact(queryClient);
      } else {
        await invalidateWholesaleLogistics(queryClient);
      }
      showToast("success", "Updated.");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePlaceRole(
    item: WholesaleNamedEntityWire,
    field: "is_route_place" | "is_receiving_gate" | "is_warehouse",
  ): Promise<void> {
    const id = String(item[config.idKey] ?? "");
    if (!id) return;
    const current =
      field === "is_route_place"
        ? item.is_route_place !== false
        : item[field] === true;
    setSaving(true);
    try {
      await updateWholesaleNamedEntity(session, "places", id, {
        [field]: !current,
        expected_version: item.version_id,
      });
      await invalidateWholesaleLogistics(queryClient);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update place roles.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleMergeGroup(sourceId: string): Promise<void> {
    if (!mergeTargetId || mergeTargetId === sourceId) return;
    setSaving(true);
    try {
      await mergeWholesaleProductGroup(session, sourceId, mergeTargetId);
      setMergingSourceId(null);
      setMergeTargetId("");
      await invalidateWholesaleCatalogImpact(queryClient);
      showToast("success", "Product group merged.");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not merge product group.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleHardDelete(id: string, name: string): Promise<void> {
    setSaving(true);
    try {
      await deleteWholesaleNamedEntity(session, config.kind, id);
      if (config.kind === "product-groups") {
        await invalidateWholesaleCatalogImpact(queryClient);
      } else {
        await invalidateWholesaleLogistics(queryClient);
      }
      showToast("success", `Deleted "${name}".`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete.",
      );
    } finally {
      setSaving(false);
    }
  }

  function handleToggleActive(
    id: string,
    item: WholesaleNamedEntityWire,
  ): void {
    if (item.active) {
      delayedDelete.scheduleDelete({
        id,
        item,
        label: item.name,
        verb: "deactivated",
        onDelete: async () => {
          await updateWholesaleNamedEntity(session, config.kind, id, {
            active: false,
          });
          await invalidateWholesaleLogistics(queryClient);
        },
      });
    } else {
      void (async () => {
        try {
          await updateWholesaleNamedEntity(session, config.kind, id, {
            active: true,
          });
          await invalidateWholesaleLogistics(queryClient);
          showToast("success", `Activated ${item.name}`);
        } catch (err) {
          showToast(
            "error",
            err instanceof Error ? err.message : "Could not activate.",
          );
        }
      })();
    }
  }

  return (
    <Card>
      <div className="flex items-start justify-between gap-4 mb-4">
        <CardHeader title={config.title} />
        <div className="flex items-center gap-3">
          <Input
            size="sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${config.title.toLowerCase()}...`}
            className="w-44"
          />
          <label className="flex items-center gap-1.5 text-xs text-text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="rounded border-border text-brand focus:ring-brand"
            />
            <span>Show inactive</span>
          </label>
          {!isAdding && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setIsAdding(true);
                setNewName("");
              }}
            >
              <PlusIcon className="w-4 h-4 mr-1" />
              Add
            </Button>
          )}
        </div>
      </div>

      {isAdding && (
        <form
          onSubmit={handleAdd}
          className="flex flex-wrap items-center gap-2 mb-4 p-3 bg-bg-raised rounded-lg border border-border"
        >
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={config.placeholder}
            className="min-w-[14rem] flex-1"
            autoFocus
            disabled={saving}
          />
          {config.kind === "places" && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {
                    label: "Stop",
                    checked: newIsRoutePlace,
                    toggle: () => setNewIsRoutePlace((v) => !v),
                  },
                  {
                    label: "Receiving gate",
                    checked: newIsReceivingGate,
                    toggle: () => setNewIsReceivingGate((v) => !v),
                  },
                  {
                    label: "Warehouse",
                    checked: newIsWarehouse,
                    toggle: () => setNewIsWarehouse((v) => !v),
                  },
                ] as const
              ).map((roleItem) => (
                <Button
                  key={roleItem.label}
                  type="button"
                  role="checkbox"
                  aria-checked={roleItem.checked}
                  size="sm"
                  variant={roleItem.checked ? "primary" : "secondary"}
                  onClick={roleItem.toggle}
                  className="h-8 gap-1 px-2.5 text-xs"
                >
                  {roleItem.checked && <CheckIcon className="h-3 w-3" />}
                  <span>{roleItem.label}</span>
                </Button>
              ))}
            </div>
          )}
          <Button size="sm" type="submit" disabled={saving || !newName.trim()}>
            {saving ? (
              <Spinner className="w-4 h-4 mr-1" />
            ) : (
              <CheckIcon className="w-4 h-4 mr-1" />
            )}
            Save
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setIsAdding(false);
              setNewName("");
            }}
            disabled={saving}
          >
            <CloseIcon className="w-4 h-4" />
          </Button>
        </form>
      )}

      {query.isLoading && items.length === 0 ? (
        <div className="flex justify-center py-6">
          <Spinner className="w-6 h-6 text-brand" />
        </div>
      ) : items.length === 0 ? (
        <p className="text-sm text-text-muted py-4 text-center">
          No entries found.
        </p>
      ) : (
        <TableContainer>
          <Thead>
            <Tr>
              <Th className="w-12 text-center text-text-muted font-normal select-none">
                #
              </Th>
              <Th>Name</Th>
              {config.kind === "places" && <Th>Roles</Th>}
              <Th className="w-28 text-center">Status</Th>
              <Th className="w-20 text-right">Actions</Th>
            </Tr>
          </Thead>
          <Tbody>
            {items.map((item, idx) => {
              const id = String(item[config.idKey] ?? item.name ?? "");
              const isEditing = editingId === id;
              const isPendingDelete = delayedDelete.isPending(id);
              const isInactive = !item.active || isPendingDelete;

              return (
                <Tr
                  key={id || idx}
                  className={isInactive ? "opacity-60" : undefined}
                >
                  <Td className="text-center text-xs font-mono text-text-muted select-none">
                    {idx + 1}
                  </Td>
                  <Td>
                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <Input
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="h-8 text-sm"
                          autoFocus
                          disabled={saving}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleSaveEdit(id);
                            if (e.key === "Escape") setEditingId(null);
                          }}
                        />
                        <Button
                          size="sm"
                          className="h-8 px-2"
                          onClick={() => handleSaveEdit(id)}
                          disabled={saving || !editName.trim()}
                        >
                          <CheckIcon className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-8 px-2"
                          onClick={() => setEditingId(null)}
                          disabled={saving}
                        >
                          <CloseIcon className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <span
                        className={
                          item.active && !isPendingDelete
                            ? "text-text-primary font-medium"
                            : "text-text-muted line-through"
                        }
                      >
                        {item.name}
                      </span>
                    )}
                  </Td>
                  {config.kind === "places" && (
                    <Td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            {
                              field: "is_route_place" as const,
                              label: "Stop",
                              active: item.is_route_place !== false,
                            },
                            {
                              field: "is_receiving_gate" as const,
                              label: "Receiving gate",
                              active: item.is_receiving_gate === true,
                            },
                            {
                              field: "is_warehouse" as const,
                              label: "Warehouse",
                              active: item.is_warehouse === true,
                            },
                          ] as const
                        ).map((roleBtn) => (
                          <Button
                            key={roleBtn.field}
                            type="button"
                            role="checkbox"
                            aria-checked={roleBtn.active}
                            size="sm"
                            variant={roleBtn.active ? "primary" : "secondary"}
                            disabled={saving || isInactive}
                            onClick={() =>
                              void handleTogglePlaceRole(item, roleBtn.field)
                            }
                            className="h-6 gap-1 px-2 text-[11px]"
                          >
                            {roleBtn.active && (
                              <CheckIcon className="h-3 w-3" />
                            )}
                            <span>{roleBtn.label}</span>
                          </Button>
                        ))}
                      </div>
                    </Td>
                  )}
                  <Td className="text-center">
                    <Pill
                      tone={
                        item.active && !isPendingDelete ? "success" : "neutral"
                      }
                      label={
                        item.active && !isPendingDelete ? "Active" : "Inactive"
                      }
                    />
                  </Td>
                  <Td className="text-right">
                    <div className="flex flex-wrap items-center justify-end gap-1">
                      {!isEditing && mergingSourceId === id ? (
                        <div className="flex items-center gap-1.5">
                          <Select
                            size="sm"
                            aria-label={`Merge ${item.name} into`}
                            value={mergeTargetId}
                            onChange={(e) => setMergeTargetId(e.target.value)}
                            className="w-40"
                          >
                            <option value="">Merge into...</option>
                            {rawItems
                              .filter(
                                (candidate) =>
                                  String(candidate[config.idKey] ?? "") !== id &&
                                  candidate.active,
                              )
                              .map((candidate) => {
                                const cid = String(candidate[config.idKey] ?? "");
                                return (
                                  <option key={cid} value={cid}>
                                    {candidate.name}
                                  </option>
                                );
                              })}
                          </Select>
                          <Button
                            size="sm"
                            variant="primary"
                            className="h-7 px-2 text-xs"
                            disabled={!mergeTargetId || saving}
                            onClick={() => void handleMergeGroup(id)}
                          >
                            Merge
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs"
                            onClick={() => {
                              setMergingSourceId(null);
                              setMergeTargetId("");
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      ) : !isEditing ? (
                        <ActionsMenu
                          variant="ghost"
                          ariaLabel={`Actions for ${item.name}`}
                          disabled={saving}
                          items={[
                            {
                              key: "edit",
                              label: "Edit",
                              icon: <PencilIcon className="w-4 h-4" />,
                              onSelect: () => {
                                setEditingId(id);
                                setEditName(item.name);
                                setEditVersion(item.version_id);
                              },
                            },
                            ...(config.kind === "product-groups"
                              ? [
                                  {
                                    key: "merge",
                                    label: "Merge into...",
                                    icon: <PlusIcon className="w-4 h-4" />,
                                    onSelect: () => {
                                      setMergingSourceId(id);
                                      setMergeTargetId("");
                                    },
                                  },
                                ]
                              : []),
                            {
                              key: "toggle",
                              label:
                                item.active && !isPendingDelete
                                  ? "Deactivate"
                                  : "Reactivate",
                              onSelect: () => handleToggleActive(id, item),
                            },
                            ...(config.kind === "product-groups"
                              ? [
                                  {
                                    key: "delete",
                                    label: "Delete",
                                    icon: <TrashIcon className="w-4 h-4" />,
                                    danger: true,
                                    onSelect: () =>
                                      setPendingHardDelete({
                                        id,
                                        name: item.name,
                                      }),
                                  },
                                ]
                              : []),
                          ]}
                        />
                      ) : null}
                    </div>
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </TableContainer>
      )}
      <ConfirmDialog
        isOpen={Boolean(pendingHardDelete)}
        title={`Delete ${config.title.toLowerCase().replace(/s$/, "")}`}
        message={
          pendingHardDelete
            ? `Permanently delete "${pendingHardDelete.name}"? This cannot be undone.`
            : ""
        }
        confirmLabel="Delete"
        confirmVariant="destructive"
        loading={saving}
        onCancel={() => {
          if (!saving) setPendingHardDelete(null);
        }}
        onConfirm={async () => {
          if (!pendingHardDelete) return;
          const target = pendingHardDelete;
          await handleHardDelete(target.id, target.name);
          setPendingHardDelete(null);
        }}
      />
    </Card>
  );
}

function ColorsSectionCard({ session }: { session: Session }): React.JSX.Element {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCanonical, setEditCanonical] = useState("");
  const [editVersion, setEditVersion] = useState<number | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [pendingDeleteColor, setPendingDeleteColor] = useState<WholesaleColorWire | null>(null);

  const query = useQuery<WholesaleColorWire[]>({
    queryKey: [...WHOLESALE_QUERY_KEYS.masterData, "colors", "including-inactive"],
    queryFn: () =>
      fetchJson<WholesaleColorWire[]>(`${COLORS_URL}?active_only=false&page_size=500`, session),
    staleTime: 60_000,
  });

  const rawColors = query.data ?? [];
  const needle = search.trim().toLowerCase();
  const colors = (showInactive
    ? rawColors
    : rawColors.filter((item) => item.active)
  ).filter((item) => !needle || item.name.toLowerCase().includes(needle));

  const newProblem = newName.trim() ? colorNameProblem(newName) : null;
  const editProblem = editName.trim() ? colorNameProblem(editName) : null;

  async function refreshColors(): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: WHOLESALE_QUERY_KEYS.masterData });
  }

  async function handleAdd(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || colorNameProblem(trimmed)) return;
    setSaving(true);
    try {
      await createWholesaleColor(session, { name: trimmed, active: true });
      setNewName("");
      setIsAdding(false);
      await refreshColors();
      showToast("success", `Color "${trimmed}" added.`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Could not add color.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveEdit(item: WholesaleColorWire): Promise<void> {
    const trimmed = editName.trim();
    if (!trimmed || colorNameProblem(trimmed)) return;
    setSaving(true);
    try {
      await updateWholesaleColor(session, item.color_id, {
        name: trimmed,
        canonical_name: editCanonical.trim().toLowerCase() || undefined,
        expected_version: editVersion,
      });
      setEditingId(null);
      setEditName("");
      setEditCanonical("");
      setEditVersion(undefined);
      await refreshColors();
      showToast("success", "Color updated.");
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Could not update color.");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(item: WholesaleColorWire): Promise<void> {
    setSaving(true);
    try {
      await updateWholesaleColor(session, item.color_id, {
        active: !item.active,
        expected_version: item.version_id,
      });
      await refreshColors();
      showToast(
        "success",
        item.active ? `Deactivated "${item.name}".` : `Reactivated "${item.name}".`,
      );
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Could not update color.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteColor(item: WholesaleColorWire): Promise<void> {
    setSaving(true);
    try {
      await deleteWholesaleColor(session, item.color_id);
      await refreshColors();
      showToast("success", `Deleted "${item.name}".`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Could not delete color.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <div className="flex items-start justify-between gap-4 mb-4">
        <CardHeader title="Colors" />
        <div className="flex items-center gap-3">
          <Input
            size="sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search colors..."
            className="w-40"
          />
          <label className="flex items-center gap-1.5 text-xs text-text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="rounded border-border text-brand focus:ring-brand"
            />
            <span>Show inactive</span>
          </label>
          {!isAdding && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setIsAdding(true);
                setNewName("");
              }}
            >
              <PlusIcon className="w-4 h-4 mr-1" />
              Add
            </Button>
          )}
        </div>
      </div>

      {isAdding && (
        <form
          onSubmit={handleAdd}
          className="space-y-2 mb-4 p-3 bg-bg-raised rounded-lg border border-border"
        >
          <div className="flex items-center gap-2">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Navy Blue or Olive"
              className="flex-1"
              autoFocus
              disabled={saving}
            />
            <Button
              size="sm"
              type="submit"
              disabled={saving || !newName.trim() || Boolean(newProblem)}
            >
              {saving ? (
                <Spinner className="w-4 h-4 mr-1" />
              ) : (
                <CheckIcon className="w-4 h-4 mr-1" />
              )}
              Save
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setIsAdding(false);
                setNewName("");
              }}
              disabled={saving}
            >
              <CloseIcon className="w-4 h-4" />
            </Button>
          </div>
          {newProblem && (
            <p className="text-xs text-error" role="alert">
              {newProblem}
            </p>
          )}
        </form>
      )}

      {query.isLoading && colors.length === 0 ? (
        <div className="flex justify-center py-6">
          <Spinner className="w-6 h-6 text-brand" />
        </div>
      ) : colors.length === 0 ? (
        <p className="text-sm text-text-muted py-4 text-center">No colors found.</p>
      ) : (
        <TableContainer>
          <Thead>
            <Tr>
              <Th className="w-12 text-center text-text-muted font-normal select-none">#</Th>
              <Th>Name</Th>
              <Th className="w-24 text-center">Status</Th>
              <Th className="w-20 text-right">Actions</Th>
            </Tr>
          </Thead>
          <Tbody>
            {colors.map((item, idx) => {
              const isEditing = editingId === item.color_id;
              return (
                <Tr key={item.color_id}>
                  <Td className="text-center font-mono text-xs text-text-muted">{idx + 1}</Td>
                  <Td>
                    {isEditing ? (
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <Input
                            size="sm"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            disabled={saving}
                            autoFocus
                          />
                          <Input
                            size="sm"
                            value={editCanonical}
                            onChange={(e) => setEditCanonical(e.target.value)}
                            placeholder="Canonical key"
                            className="w-32"
                            disabled={saving}
                          />
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={saving || !editName.trim() || Boolean(editProblem)}
                            onClick={() => void handleSaveEdit(item)}
                          >
                            Save
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={saving}
                            onClick={() => {
                              setEditingId(null);
                              setEditName("");
                              setEditCanonical("");
                              setEditVersion(undefined);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                        {editProblem && (
                          <p className="text-xs text-error" role="alert">
                            {editProblem}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span
                          className={
                            item.active
                              ? "text-text-primary font-medium"
                              : "text-text-muted line-through"
                          }
                        >
                          {item.name}
                        </span>
                        {item.is_preset && (
                          <Pill tone="neutral" label="Preset" />
                        )}
                      </div>
                    )}
                  </Td>
                  <Td className="text-center">
                    <Pill
                      tone={item.active ? "success" : "neutral"}
                      label={item.active ? "Active" : "Inactive"}
                    />
                  </Td>
                  <Td className="text-right">
                    {!isEditing && (
                      <ActionsMenu
                        variant="ghost"
                        ariaLabel={`Actions for color ${item.name}`}
                        disabled={saving}
                        items={[
                          {
                            key: "edit",
                            label: "Edit",
                            icon: <PencilIcon className="w-4 h-4" />,
                            onSelect: () => {
                              setEditingId(item.color_id);
                              setEditName(item.name);
                              setEditCanonical(item.canonical_name || "");
                              setEditVersion(item.version_id);
                            },
                          },
                          {
                            key: "toggle",
                            label: item.active ? "Deactivate" : "Reactivate",
                            onSelect: () => void handleToggleActive(item),
                          },
                          ...(!item.is_preset
                            ? [
                                {
                                  key: "delete",
                                  label: "Delete",
                                  icon: <TrashIcon className="w-4 h-4" />,
                                  danger: true,
                                  onSelect: () => setPendingDeleteColor(item),
                                },
                              ]
                            : []),
                        ]}
                      />
                    )}
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </TableContainer>
      )}
      <ConfirmDialog
        isOpen={Boolean(pendingDeleteColor)}
        title="Delete color"
        message={
          pendingDeleteColor
            ? `Permanently delete custom color "${pendingDeleteColor.name}"?`
            : ""
        }
        confirmLabel="Delete"
        confirmVariant="destructive"
        loading={saving}
        onCancel={() => {
          if (!saving) setPendingDeleteColor(null);
        }}
        onConfirm={async () => {
          if (!pendingDeleteColor) return;
          const target = pendingDeleteColor;
          await handleDeleteColor(target);
          setPendingDeleteColor(null);
        }}
      />
    </Card>
  );
}

export function WholesaleLogisticsSettings({
  session,
  activeSection,
}: {
  session: Session;
  activeSection?: LogisticsSectionId;
}): React.JSX.Element {
  if (activeSection === "colors") {
    return <ColorsSectionCard session={session} />;
  }
  if (activeSection) {
    const matched = SECTIONS.find((s) => s.kind === activeSection);
    return matched ? (
      <LogisticsSectionCard
        key={matched.kind}
        session={session}
        config={matched}
      />
    ) : (
      <div />
    );
  }
  return (
    <div className="space-y-6">
      {SECTIONS.map((section) => (
        <LogisticsSectionCard
          key={section.kind}
          session={session}
          config={section}
        />
      ))}
      <ColorsSectionCard session={session} />
    </div>
  );
}
export default WholesaleLogisticsSettings;
