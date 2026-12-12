import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, useOutletContext } from 'react-router-dom';
import { Project } from '../types';
import { ProjectDetailView } from '../components/ProjectDetailView';
import { getProjectBySlugOrId } from '../services/firestoreService';
import { readEmbeddedProject } from '../services/embeddedData';
import { canViewItem } from '../services/utils';
import { useAuth } from '../contexts/AuthContext';
import type { HomeContext } from './HomePage';
import { usePageTitle } from '../utils/usePageTitle';

const ProjectPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // Profiles are pages now: /u/<uid> redirects to /u/<handle> once loaded.
  const openProfile = (uid: string) => navigate(`/u/${uid}`);
  const { user, profile } = useAuth();
  const {
    projects,
    userVotes,
    votingPending,
    handleVote,
    requireAuth,
  } = useOutletContext<HomeContext>();

  // A server-rendered page carries the project, so it shows at once (see embeddedData)
  const [project, setProject] = useState<Project | null>(() => (id ? readEmbeddedProject(id) : null));
  const [loading, setLoading] = useState(() => !(id && readEmbeddedProject(id)));
  const projectRef = useRef(project);
  projectRef.current = project;
  usePageTitle(project ? `${project.title} by ${project.displayName || project.studentName || 'a GoBoard student'}` : loading ? 'Project' : 'Project not found');

  // Try to find the project in the already-loaded list first, then fall back to Firestore
  useEffect(() => {
    if (!id) return;

    const fromList = projects.find(p => p.slug === id || p.id === id);
    if (fromList) {
      setProject(fromList);
      setLoading(false);
      return;
    }

    // Not in the local list yet (fresh load or refresh): fetch it. Clear the previous
    // project first, and ignore a late answer for an id we've already left, so a slow
    // request can never show the wrong project. The copy sent with the page shows
    // meanwhile; it may be a few minutes old, so the fresh one replaces it.
    let cancelled = false;
    const embedded = readEmbeddedProject(id);
    const isThis = (p: Project | null) => !!p && (p.slug === id || p.id === id);
    const showing = isThis(projectRef.current) ? projectRef.current : embedded;
    setProject(showing);
    setLoading(!showing);
    getProjectBySlugOrId(id)
      .then(p => {
        if (cancelled) return;
        // null can also mean the request failed: keep the copy from the page then
        if (p || !embedded) setProject(p);
        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        console.error('Failed to fetch project:', err);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, projects]);

  const handleUpdateProject = useCallback((updated: Project) => {
    setProject(updated);
  }, []);

  const handleBack = useCallback(() => {
    if (window.history.state && typeof window.history.state.idx === 'number' && window.history.state.idx > 0) {
      navigate(-1);
    } else {
      navigate('/browse');
    }
  }, [navigate]);

  if (loading) {
    return (
      <div className="max-w-[1440px] mx-auto flex items-center justify-center py-24">
        <div className="w-8 h-8 border-2 border-neutral-200 border-t-neutral-600 rounded-full animate-spin" />
      </div>
    );
  }

  const isAllowedToView = project ? canViewItem(project, user?.uid, profile?.isAdmin) : false;

  if (!project || !isAllowedToView) {
    return (
      <div className="max-w-[1440px] mx-auto text-center py-24">
        <h2 className="text-xl font-semibold text-neutral-900 mb-2">Project not found</h2>
        <p className="text-sm text-neutral-400 mb-6">This project may have been removed, is pending review, or doesn't exist.</p>
        <button
          onClick={handleBack}
          className="text-sm font-medium text-gouni-primary hover:underline"
        >
          Back to projects
        </button>
      </div>
    );
  }

  return (
    <>
      <ProjectDetailView
        project={project}
        onBack={handleBack}
        onUpdateProject={handleUpdateProject}
        allProjects={projects}
        onProjectClick={(p) => navigate(`/project/${p.slug || p.id}`)}
        onVote={handleVote}
        onRequireAuth={() => requireAuth(() => {})}
        onProfileClick={(userId) => openProfile(userId)}
        voted={userVotes.has(project.id)}
        disabled={votingPending.has(project.id)}
      />

    </>
  );
};

export default ProjectPage;
